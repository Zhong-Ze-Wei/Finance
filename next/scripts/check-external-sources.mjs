import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values} = parseArgs({options:{
  data:{type:'string'}, baseline:{type:'boolean'}, screenshots:{type:'string'},
}});
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN && values.data, 'Set API_TOKEN and provide stored provider source metadata with --data');
const saved = JSON.parse(await readFile(values.data, 'utf8'));
assert.ok(saved.sources.length > 1 && saved.sources.every(source=>source.title && /^https?:/.test(source.url)));
if (values.screenshots) await mkdir(values.screenshots, {recursive:true});

const auth = await fetch(new URL('api/v1/auth/login', url), {
  method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(25000),
  body:JSON.stringify({password:process.env.API_TOKEN}),
});
assert.equal(auth.status, 200);
const cookie = auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(cookie);
const {chromium} = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
const askPath = location=>location.pathname.endsWith('/research/ask');
const excerpt = '检索返回的原句保留原样。<em>纯文本核对</em>';
const report = {
  label:'联网1', title:'机构报告中的价格观察与数据披露',
  url:'https://example.org/research/report', excerpt, institution:true,
};
const second = {label:'联网2', title:'第二条检索资料', url:'https://example.org/research/second', excerpt:'补充证据。'};

try {
  for (const [width,height,scenario] of [[320,470,'native'],[1440,900,'native'],[390,844,'excerpt'],[390,844,'regroup']]) {
    if (values.baseline && scenario!=='native') continue;
    const phone = width < 640;
    const context = await browser.newContext({
      viewport:{width,height}, hasTouch:phone, isMobile:phone, reducedMotion:'reduce', serviceWorkers:'block',
    });
    await context.addCookies([{
      name:'observer_session', value:cookie.split(';')[0].slice('observer_session='.length),
      domain:url.hostname, path:new URL('api',url).pathname, secure:url.protocol==='https:', httpOnly:true, sameSite:'Strict',
    }]);
    await context.addInitScript(theme=>localStorage.setItem('finance-theme',theme),phone?'midnight':'paper');
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    const markdown = Promise.withResolvers();
    const regroup = scenario==='regroup';
    if (regroup) await page.route(location=>location.pathname.includes('/assets/react-markdown-'),async route=>{
      await markdown.promise;
      await route.continue();
    });
    const native = scenario==='native';
    const external = native ? saved.sources.map((source,i)=>({...source,label:`搜索来源 ${i+1}`})) : [report,second];
    const content = native
      ? '录入回执中的第三方出处，原文与其发布时间可以从来源清单继续核对。'
      : regroup
        ? '资料位置可在回答下方核对。[【联网1】](https://example.org/unverified) 与【联网2】。'
        : '## 结论\n\n材料中的说法可从【联网1】核对。\n\n## 逐项对照\n\n原句仍对应【联网1】。';
    const answer = {content,model:native?saved.model:'Tavily evidence replay',searched:true,
      searchProvider:native?'aiping':'tavily',external,news:[],chart:null};
    let replayCount = 0;
    await page.route(askPath,route=>{
      replayCount++;
      return route.fulfill({json:answer});
    });
    let externalVisits = 0;
    await context.route(location=>external.some(source=>new URL(source.url).href===location.href),route=>{
      externalVisits++;
      return route.fulfill({body:'Third-party page navigation test',contentType:'text/plain'});
    });
    try {
      await page.goto(new URL('?view=home#asset-board',url).href,{waitUntil:'commit',timeout:25000});
      await page.locator('#asset-detail svg.market-chart__svg').waitFor({timeout:25000});
      await page.getByRole('button',{name:'新闻与问答',exact:true}).click();
      const qa = page.getByRole('region',{name:'AI 问答'});
      const question = '核对回答所用的第三方资料';
      await qa.getByRole('textbox',{name:'关于当前标的的问题'}).fill(question);
      await qa.getByRole('button',{name:'提问',exact:true}).click();
      const result = qa.locator('.research-answer');
      await result.getByRole('heading',{name:question,exact:true}).waitFor();
      const sources = result.locator('.research-sources');
      const more = sources.locator('.research-sources__more');
      await sources.locator(':scope > summary').click();
      const rowFor = source=>sources.locator('.research-source').filter({has:page.getByText(source.title,{exact:true})});
      const source = external[0];
      const row = rowFor(source);
      if (native) {
        assert.match(await row.textContent(),/仅来源链接/);
        assert.equal(await result.locator('[data-research-reference^="联网"]').count(),0);
      }
      if (values.baseline) {
        assert.equal(await row.getAttribute('href')===source.url,true);
        const popup = page.waitForEvent('popup');
        await row.click();
        await (await popup).close();
        assert.equal(await page.getByRole('dialog').count(),0);
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({width,height,scenario,opensPopupDirectly:true}));
        continue;
      }

      async function inspect(trigger,proof,{move=false,visit=false,file=false}={}) {
        await trigger.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
        const prior = await trigger.elementHandle();
        const top = (await trigger.boundingBox()).y;
        const visits = externalVisits;
        await trigger.press('Enter');
        const dialog = page.getByRole('dialog',{name:proof.title,exact:true});
        const hasExcerpt = Boolean(proof.excerpt);
        await dialog.getByRole('heading',{name:hasExcerpt?'本次问答使用的检索摘录':'本次回执仅提供来源链接',exact:true}).waitFor();
        assert.ok((await dialog.locator('.modal__header').textContent()).includes(new URL(proof.url).hostname));
        const original = dialog.getByRole('link',{name:'打开原文',exact:true});
        assert.equal(await original.getAttribute('href')===proof.url,true);
        assert.equal(await original.getAttribute('target'),'_blank');
        assert.equal(await original.getAttribute('rel'),'noopener noreferrer');
        const quote = dialog.locator('blockquote');
        assert.equal(await quote.count(),Number(hasExcerpt));
        if (hasExcerpt) {
          assert.equal(await quote.textContent(),proof.excerpt);
          assert.equal(await quote.locator('*').count(),0);
        }
        const link = await original.boundingBox();
        assert.ok(link.x>=0 && link.x+link.width<=width+1 && link.y>=0 && link.y+link.height<=height+1);
        assert.equal(externalVisits,visits);
        assert.equal(context.pages().length,1);
        if (file && values.screenshots) await page.screenshot({
          path:join(values.screenshots,`sources-${scenario}-${width}.png`),animations:'disabled',
        });
        if (visit) {
          const pending = page.waitForEvent('popup');
          await original.click();
          const popup = await pending;
          await popup.waitForLoadState();
          assert.equal(popup.url()===new URL(proof.url).href,true);
          await popup.close();
          assert.equal(externalVisits,visits+1);
        }
        if (move) {
          markdown.resolve();
          await page.waitForFunction(node=>!node.isConnected,prior);
          assert.equal(await more.getAttribute('open'),null);
        }
        await dialog.getByRole('button',{name:'返回回答',exact:true}).click();
        const returningNode = await trigger.elementHandle();
        await page.waitForFunction(node=>node===document.activeElement,returningNode);
        const moved = Math.abs((await trigger.boundingBox()).y-top);
        assert.ok(moved<=2,`The source returns to its viewport position (shift ${moved}px)`);
        assert.equal(replayCount,1);
      }

      if (regroup) {
        assert.ok(await sources.locator(':scope > ul').locator('button[data-research-source="联网1"]').isVisible());
        await inspect(row,source,{move:true});
        assert.equal(await more.getAttribute('open'),'');
        assert.ok(await more.locator('button[data-research-source="联网1"]').isVisible());
      } else if (native) {
        await inspect(row,source,{visit:true,file:true});
        await more.locator(':scope > summary').click();
        await inspect(rowFor(external[1]),external[1]);
        assert.equal(await more.getAttribute('open'),'');
      } else {
        const details = result.locator('.research-answer__details');
        await details.locator(':scope > summary').click();
        const inline = result.locator('button[data-research-reference="联网1"]');
        await inline.nth(1).waitFor();
        await inspect(inline.nth(1),source,{file:true});
        await inspect(row,source);
      }
      assert.equal(await sources.getAttribute('open'),'');
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({width,height,scenario,rowRestored:true,openedInPlace:true,explicitLinkVisited:native,externalVisits,providerCalls:0}));
    } finally {
      markdown.resolve();
      await context.close();
    }
  }
} finally {
  await browser.close();
}
