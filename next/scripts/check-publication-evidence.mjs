import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const {values}=parseArgs({options:{data:{type:'string'},baseline:{type:'boolean'},screenshots:{type:'string'}}});
assert.ok(values.data && process.env.API_TOKEN);
const {instrumentId,item,latest,brief,details}=JSON.parse(await readFile(values.data,'utf8'));
assert.equal(latest.status,'available');
assert.ok(latest.comparison.closeAfter);
const saved={...latest,
  candles:latest.candles.filter(candle=>Date.parse(candle[0])<=Date.parse(latest.comparison.publishedAt)),
  comparison:{...latest.comparison,closeAfter:null},
};
assert.ok(saved.candles.length && saved.candles.length<latest.candles.length);
const news={articleId:item.id,label:'新闻1',title:item.title,date:item.publishedAt,
  material:{kind:'feed',url:details.item.url,publisher:item.source,excerpt:item.preview??''}};
const articleSnapshot={...saved,articleId:item.id,title:item.title,newsLabel:news.label,label:'日线1'};
const url=liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
if(values.screenshots) await mkdir(values.screenshots,{recursive:true});
const auth=await fetch(new URL('api/v1/auth/login',url),{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({password:process.env.API_TOKEN}),signal:AbortSignal.timeout(20000)});
assert.equal(auth.status,200);
const session=auth.headers.getSetCookie().find(value=>value.startsWith('observer_session='));
assert.ok(session);

const {chromium}=await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser=await chromium.launch({executablePath:process.env.FINANCE_CHROMIUM_PATH});
try {
  for(const [width,height] of values.baseline?[[320,470]]:[[1440,900],[390,844],[320,470]]) {
    const touch=width<640;
    const context=await browser.newContext({viewport:{width,height},hasTouch:touch,isMobile:touch,serviceWorkers:'block'});
    await context.addCookies([{name:'observer_session',value:session.split(';')[0].slice('observer_session='.length),
      domain:url.hostname,path:new URL('api',url).pathname,secure:url.protocol==='https:',httpOnly:true,sameSite:'Strict'}]);
    const page=await context.newPage();
    page.setDefaultTimeout(15000);
    const press=control=>touch?control.tap():control.click();
    const focus=async control=>page.waitForFunction(node=>node===document.activeElement,await control.elementHandle());
    const shot=name=>values.screenshots && page.screenshot({path:join(values.screenshots,`publication-evidence-${width}-${name}.png`),animations:'disabled'});
    const dayRequests=[], errors=[];
    let articleUnavailable=false;
    page.on('pageerror',error=>errors.push(error.message));
    const articlePath=new URL(`api/v1/news/items/${encodeURIComponent(item.id)}`,url).pathname;
    await page.route(request=>request.pathname===articlePath,route=>articleUnavailable
      ? route.fulfill({status:404,json:{message:'验收模拟报道暂不可读取。'}}) : route.fulfill({json:details}));
    await page.route(request=>request.pathname===articlePath+'/daily-context',route=>{
      dayRequests.push(route.request().url());
      return route.fulfill({json:latest});
    });
    await page.route(request=>request.pathname.endsWith('/news/brief')&&request.searchParams.get('instrumentId')===instrumentId,
      route=>route.fulfill({json:brief}));

    const single=width===390;
    const dayLabel=single?'日线':'日线1';
    const chart={
      from:saved.candles[0][5]??saved.candles[0][0].slice(0,10),to:saved.comparison.closeAtOrBefore.session,
      sessions:saved.candles.length,source:saved.source,candles:saved.candles,publication:saved.comparison,publicationArticleId:item.id,
    };
    const answer={
      content:`## 结论\n\n可核对这篇报道【新闻1】和当时日线【${dayLabel}】。\n\n## 逐项对照\n\n回答时尚无后续收盘。【新闻1】`,
      model:'证据回放',searched:false,news:[news],external:[],chart:single?chart:null,
      ...(single?{}:{articleCharts:[articleSnapshot]}),
    };
    const submissions=[];
    await page.route(request=>request.pathname.endsWith('/research/ask'),route=>{
      submissions.push(route.request().postDataJSON());
      return route.fulfill({json:answer});
    });
    await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
    const market=page.locator('#asset-detail'), plot=market.locator('svg.market-chart__svg');
    const card=page.locator('#watchlist-cards .asset-card').filter({has:page.getByText('BINANCE:BTCUSDT',{exact:true})});
    await press(card);
    await plot.waitFor({timeout:20000});
    await market.locator('[data-chart-preview="true"]').waitFor({state:'hidden'});
    if(!single) {
      await plot.evaluate(node=>node.focus({preventScroll:true}));
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
    }
    const readout=market.locator('.market-chart__values time');
    const selectedDay=await readout.getAttribute('datetime');
    await press(page.getByRole('button',{name:'新闻与问答',exact:true}));
    await page.waitForFunction(()=>document.getElementById('asset-detail')?.dataset.marketPage==='research');
    const newsArea=market.getByRole('region',{name:'BTC相关新闻',exact:true});
    await newsArea.locator('.research-news-list').waitFor();
    const attach=newsArea.getByRole('button',{name:`加入问答 ${item.title}`,exact:true});
    if(!await attach.isVisible()) await press(newsArea.getByRole('button',{name:/^查看全部 \d+ 条$/}));
    await press(attach);
    const qa=market.getByRole('region',{name:'AI 问答',exact:true});
    const question='如何核对这篇报道和回答当时用过的日线？';
    await qa.getByRole('textbox',{name:'关于当前标的的问题'}).fill(question);
    await press(qa.getByRole('button',{name:'提问',exact:true}));
    const answerBody=qa.locator('.research-answer');
    const daily=answerBody.locator(`.markdown button[data-research-reference="${dayLabel}"]`);
    const reading=answerBody.locator('.research-answer__details');
    const opening=reading.locator('button[data-research-reference="新闻1"]');
    const report=page.getByRole('dialog',{name:item.title,exact:true});
    const latestButton=report.getByRole('button',{name:values.baseline?'看发布前后 K 线':'查看最新对照',exact:true});
    await press(daily);
    const original=page.getByRole('dialog').filter({hasText:'暂无后续收盘记录'});
    await original.waitFor();
    const originalCloses=await original.locator('.publication-chart__closes').textContent();
    await press(original.getByRole('button',{name:'返回回答',exact:true}));
    await focus(daily);
    await press(reading.locator('summary'));
    await press(opening);
    const answerScroll=await page.evaluate(()=>scrollY);
    if(values.baseline) {
      assert.equal(await report.getByRole('button',{name:'查看回答所用日线',exact:true}).count(),0);
      await press(latestButton);
      const chart=page.getByRole('dialog',{name:/报道发布前后 K 线/});
      await chart.locator('.publication-chart__closes').waitFor();
      assert.notEqual(await chart.locator('.publication-chart__closes').textContent(),originalCloses);
      assert.equal(dayRequests.length,1);
      await shot('before');
      console.log(JSON.stringify({width,height,sameAnswerDifferentCloses:true,dailyRequests:1,providerCalls:0}));
      await context.close();
      continue;
    }

    async function checkFromReport() {
      const snapshot=report.getByRole('button',{name:'查看回答所用日线',exact:true});
      await snapshot.scrollIntoViewIfNeeded();
      const body=report.locator('.modal__body');
      const scroll=await body.evaluate(node=>node.scrollTop);
      await press(snapshot);
      const snapshotView=page.getByRole('dialog',{name:'BTC · 回答所用日线',exact:true});
      assert.equal(await snapshotView.locator('.publication-chart__closes').textContent(),originalCloses);
      if(width===320) {
        const [box,bodyBox]=await Promise.all([snapshotView.locator('svg.market-chart__svg').boundingBox(),snapshotView.locator('.modal__body').boundingBox()]);
        assert.ok(box && bodyBox && box.height>=120 && box.y>=bodyBox.y
          && box.y+box.height<=Math.min(height,bodyBox.y+bodyBox.height)+1,JSON.stringify({box,bodyBox}));
      }
      assert.equal(await page.getByRole('dialog').count(),1);
      await shot('saved');
      await press(snapshotView.getByRole('button',{name:'返回报道',exact:true}));
      await focus(snapshot);
      assert.equal(await body.evaluate(node=>node.scrollTop),scroll);
    }
    await checkFromReport();
    assert.equal(dayRequests.length,0);
    await press(latestButton);
    const newest=page.getByRole('dialog',{name:'BTC · 最新发布前后 K 线',exact:true});
    await newest.locator('.publication-chart__closes').waitFor();
    assert.notEqual(await newest.locator('.publication-chart__closes').textContent(),originalCloses);
    await press(newest.getByRole('button',{name:'返回报道',exact:true}));
    await focus(latestButton);
    await press(report.getByRole('button',{name:'返回回答',exact:true}));
    await focus(opening);
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-answerScroll)<=2);
    assert.notEqual(await reading.getAttribute('open'),null);

    const sources=answerBody.locator('.research-sources');
    await press(sources.locator(':scope > summary'));
    const fromSources=sources.locator('button.research-source').filter({hasText:item.title});
    articleUnavailable=true;
    await press(fromSources);
    await report.getByRole('alert').waitFor();
    await checkFromReport();
    await press(report.getByRole('button',{name:'返回回答',exact:true}));
    await focus(fromSources);
    assert.equal(await readout.getAttribute('datetime'),selectedDay);
    assert.deepEqual(submissions.map(data=>data.articleIds),[[item.id]]);
    assert.equal(dayRequests.length,1,'Only the explicitly selected latest comparison fetches daily context');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({width,height,single,matchedSnapshot:true,reportUnavailableStillOpened:true,dailyRequests:1,providerCalls:0}));
    await context.close();
  }
} finally {await browser.close();}
