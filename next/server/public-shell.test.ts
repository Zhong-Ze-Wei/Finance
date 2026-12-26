import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const root = 'https://observer.example/finance/';
const worker = readFileSync(new URL('../public/finance-shell.js',import.meta.url),'utf8');
const currentScript = root+'assets/index-aaaaaaaa.js';
const style = root+'assets/index-bbbbbbbb.css';

function setup() {
  const storage = new Map<string,Response>();
  const calls: {url:string; credentials?:string}[] = [];
  const listeners = new Map<string,(event:object)=>void>();
  let skipWaiting = false;
  let claimed = false;
  let deliverStyle503 = false;
  let publicMarker = true;
  let version = currentScript;
  const cache = {
    match: async (url:string) => storage.get(url)?.clone(),
    keys: async () => [...storage.keys()].map(url=>({url})),
    put: async (url:string,response:Response) => {storage.set(url,response.clone());},
    delete: async (url:string) => storage.delete(url),
  };
  runInNewContext(worker,{
    URL,setTimeout,
    self: {
      registration:{scope:root},
      addEventListener:(event:string,listener:(event:object)=>void)=>listeners.set(event,listener),
      skipWaiting:()=>{skipWaiting=true;},
      clients:{claim:()=>{claimed=true;}},
    },
    caches:{open:async ()=>cache},
    fetch:async (request:string|{url:string},options?:RequestInit) => {
      const url = typeof request==='string' ? request : request.url;
      calls.push({url,credentials:options?.credentials});
      if (url===style && deliverStyle503) {
        deliverStyle503=false;
        return new Response('Unavailable',{status:503});
      }
      if (url===root || url===root+'?view=home') {
        const html = `${publicMarker ? '<meta name="finance-shell" content="public">' : ''}<script src="${version}"></script><link href="${style}">`;
        return new Response(html,{headers:{'Content-Type':'text/html','Date':new Date().toUTCString()}});
      }
      return new Response('asset',{headers:{'Content-Type':url===style ? 'text/css' : 'text/javascript'}});
    },
  });
  function dispatch(type: string, request?: {url:string; cache?:RequestCache}) {
    const tasks: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    listeners.get(type)!({
      request:request && {...request,method:'GET',mode:'navigate',headers:new Headers()},
      waitUntil:(promise:Promise<unknown>)=>tasks.push(promise),
      respondWith:(promise:Promise<Response>)=>{response=promise;},
    });
    return {response,background:Promise.all(tasks)};
  }
  const install = async () => {
    await dispatch('install').background;
    await dispatch('activate').background;
    assert.ok(skipWaiting && claimed);
  };
  return {storage,calls,dispatch,install,failStyleOnce:()=>{deliverStyle503=true;},
    release:(script:string)=>{version=script;},rollback:()=>{publicMarker=false;}};
}

test('a temporary asset failure retries anonymously and the home link reuses the complete shell',async()=>{
  const h = setup();
  h.failStyleOnce();
  await h.install();
  assert.deepEqual([...h.storage.keys()].sort(),[root,currentScript,style].sort());
  assert.equal(h.calls.filter(call=>call.url===style).length,2);
  assert.ok(h.calls.every(call=>call.credentials==='omit'));
  const requests = h.calls.length;
  const visit = h.dispatch('fetch',{url:root+'?view=home',cache:'default'});
  assert.match(await (await visit.response!).text(),/index-aaaaaaaa/);
  await visit.background;
  assert.equal(h.calls.length,requests);
  for (const url of [root+'?view=home&invite=other',root+'api/v1/dashboard']) {
    assert.equal(h.dispatch('fetch',{url}).response,undefined);
  }
});

test('a recent shell with a missing asset falls back to the network and repairs its cache',async()=>{
  const h = setup();
  await h.install();
  h.storage.delete(currentScript);
  const visit = h.dispatch('fetch',{url:root+'?view=home'});
  assert.match(await (await visit.response!).text(),/index-aaaaaaaa/);
  assert.ok(h.calls.some(call=>call.url===root+'?view=home'));
  await visit.background;
  assert.ok(h.storage.has(currentScript));
});

test('explicit reload updates the next normal visit and a rollback removes the cached document',async()=>{
  const h = setup();
  await h.install();
  const newScript = root+'assets/index-cccccccc.js';
  h.release(newScript);
  const reload = h.dispatch('fetch',{url:root+'?view=home',cache:'reload'});
  assert.equal(reload.response,undefined);
  await reload.background;
  assert.match(await h.storage.get(root)!.clone().text(),/index-cccccccc/);
  assert.ok(h.storage.has(currentScript), 'Keep the preceding release available to open tabs');
  h.rollback();
  await h.dispatch('fetch',{url:root,cache:'reload'}).background;
  assert.equal(h.storage.has(root),false);
});

test('本机通知只显示通用内容，点击只能打开当前作用域内的通知设置或触发记录',async()=>{
  const handlers=new Map<string,(e:object)=>void>();
  const notifications: {title:string;body:string;data:{test:boolean}}[]=[];
  const opened:string[]=[];
  runInNewContext(worker,{URL,self:{
    registration:{scope:root,showNotification:async(title:string,options:object)=>notifications.push({title,...options} as typeof notifications[number])},
    clients:{openWindow:async(url:string)=>opened.push(url)},
    addEventListener:(kind:string,listener:(e:object)=>void)=>handlers.set(kind,listener),
  }});
  const tasks:Promise<unknown>[]=[];
  const waitUntil=(work:Promise<unknown>)=>tasks.push(work);
  for(const value of [true,false]){
    handlers.get('push')!({data:{json:()=>({title:'private',body:'private',test:value,url:'https://example.org'})},waitUntil});
    await Promise.all(tasks);
    const latest=notifications.at(-1)!;
    assert.doesNotMatch(JSON.stringify(latest),/private|example\.org/);
    assert.equal(latest.data.test,value);
    handlers.get('notificationclick')!({notification:{data:{...latest.data,url:'https://example.org'},close:()=>{}},waitUntil});
    await Promise.all(tasks);
  }
  assert.deepEqual(opened,[root+'?notifications=channels',root+'?notifications=records']);
});
