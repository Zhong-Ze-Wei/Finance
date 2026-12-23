import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { liveAppUrl } from './live-url.ts';

const { values } = parseArgs({ options: {
  isolated: { type: 'boolean' }, before: { type: 'boolean' }, recovery: { type: 'boolean' }, screenshots: { type: 'string' },
} });
const url = liveAppUrl(process.env.OBSERVER_URL ?? 'http://127.0.0.1:3100');
assert.ok(process.env.API_TOKEN, 'Set API_TOKEN for the browser test session');
if (values.isolated) assert.equal(url.hostname, '127.0.0.1', 'Archive and restore require a local fixture');
if (values.screenshots) await mkdir(values.screenshots, { recursive: true });

const auth = await fetch(new URL('api/v1/auth/login', url), {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: process.env.API_TOKEN }), signal: AbortSignal.timeout(25000),
});
assert.equal(auth.status, 200);
const cookie = auth.headers.getSetCookie().find(value => value.startsWith('observer_session='));
assert.ok(cookie);
const issues = await fetch(new URL('api/v1/events?kind=activity&delivery=issues&view=inbox',url),{
  headers:{ Authorization: `Bearer ${process.env.API_TOKEN}` }, signal: AbortSignal.timeout(25000),
});
assert.equal(issues.status,200);
const { events, deliveries } = await issues.json();
assert.equal(events.length,1,'Use a workspace with a single historical mail failure');
const event = events[0];
assert.equal(event.kind,'external');
const viewPath = new URL(`api/v1/events/${encodeURIComponent(event.id)}/view`,url).pathname;
const historyPath = new URL(`api/v1/events/${encodeURIComponent(event.id)}/deliveries`,url).pathname;
const failedDelivery=deliveries.find(item=>item.status==='failed');
assert.ok(failedDelivery);
const channelPath = new URL(`api/v1/channels/${encodeURIComponent(failedDelivery.channelId)}`,url).pathname;

const { chromium } = await import(process.env.FINANCE_PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({ executablePath: process.env.FINANCE_CHROMIUM_PATH });
try {
  for (const [width, height] of [[1440,900], [390,844], [320,470]]) {
    const touch = width <= 390;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
    await context.addCookies([{
      name: 'observer_session', value: cookie.split(';')[0].slice('observer_session='.length),
      domain: url.hostname, path: new URL('api', url).pathname, secure: url.protocol === 'https:', httpOnly: true, sameSite: 'Strict',
    }]);
    const page = await context.newPage();
    try {
      const writes = [], errors = [];
      const verifyArchive = Boolean(values.isolated && width===320);
      const verifyChannelChange = Boolean(values.recovery && verifyArchive);
      const delayHistory = Promise.withResolvers();
      let delayed = false;
      page.on('pageerror', error=>errors.push(error.message));
      await page.route('**/api/v1/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() === 'GET') {
          if (values.recovery && path===historyPath && !delayed) {
            delayed=true;
            await delayHistory.promise;
            return route.continue().catch(()=>{});
          }
          return route.continue();
        }
        writes.push({ path, method:request.method() });
        if (verifyArchive && path===viewPath && request.method()==='PATCH') return route.continue();
        if (verifyChannelChange && (path===channelPath && request.method()==='PATCH'
          || path===channelPath+'/test' && request.method()==='POST')) return route.continue();
        await route.abort();
      });
      const capture = name => values.screenshots && page.screenshot({path:join(values.screenshots,`delivery-entry-${width}-${name}.png`),animations:'disabled'});
      const bell = page.locator('#global-reminders');
      const reminders = page.getByRole('dialog',{name:'提醒',exact:true});
      const records = reminders.getByRole('tab',{name:/^触发记录/});
      const rules = reminders.getByRole('tab',{name:'提醒规则',exact:true});
      const issueFilter = reminders.getByRole('button',{name:'需处理',exact:true});
      const row = reminders.locator('.event-card').filter({has:page.getByRole('heading',{name:event.title,exact:false})});
      const detail = page.getByRole('dialog',{name:event.title,exact:true});
      async function focus(locator) { await page.waitForFunction(node=>node===document.activeElement,await locator.elementHandle()); }
      async function oneDialog(locator) {
        await locator.waitFor();
        assert.equal(await page.getByRole('dialog').count(),1);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      }

      await page.goto(url.href+'#asset-board',{waitUntil:'commit'});
      await page.locator('#asset-detail svg.market-chart__svg').waitFor({timeout:20000});
      await bell.click();
      await oneDialog(reminders);
      if (values.before) {
        assert.equal(await rules.getAttribute('aria-selected'),'true');
        await records.click();
        await row.waitFor();
        assert.equal(await issueFilter.getAttribute('aria-pressed'),'false');
        assert.equal(await row.locator('.event-card__later-test').count(),0);
        await capture('before');
        assert.deepEqual(writes,[]);
        console.log(JSON.stringify({width,height,opensRules:true,issueFilter:false,laterReceipt:false,writes:0}));
        continue;
      }
      assert.equal(await records.getAttribute('aria-selected'),'true');
      assert.equal(await issueFilter.getAttribute('aria-pressed'),'true');
      await row.waitFor();
      const failure = row.getByText(/发送失败 · HTTP 403/);
      const later = row.getByText(/后续渠道测试已由服务接受/);
      await failure.waitFor();
      await later.waitFor();
      await row.getByText(/^接口通知 · /).waitFor();
      const visible = await reminders.locator('.modal__body').boundingBox();
      for (const receipt of [failure,later]) {
        const box = await receipt.boundingBox();
        assert.ok(visible && box && box.y>=visible.y && box.y+box.height<=visible.y+visible.height+1, 'Both receipts fit in the initial view');
      }
      assert.equal(await reminders.getByRole('navigation',{name:'记录翻页'}).count(),0);
      await capture('inbox');
      await rules.click();
      assert.equal(await rules.getAttribute('aria-selected'),'true');
      if (touch) await records.tap();
      else await rules.press('ArrowRight');
      await row.waitFor();
      assert.equal(await issueFilter.getAttribute('aria-pressed'),'true');

      await row.click();
      await oneDialog(detail);
      const currentChannel=page.getByRole('dialog',{name:'当前通知渠道',exact:true});
      const channelEntry=detail.getByRole('button',{name:'查看当前渠道',exact:true});
      const channelStatus=currentChannel.locator('.channel-check__status');
      let channelName;
      if (values.recovery) {
        const early=detail.getByRole('button',{name:/^查看当前渠道 · /});
        await detail.getByText('正在读取投递记录…',{exact:true}).waitFor();
        await early.click();
        await oneDialog(currentChannel);
        await currentChannel.getByText('邮件服务已接受',{exact:true}).waitFor();
        channelName=await currentChannel.locator('.modal__header p').textContent();
        assert.ok(await currentChannel.locator('time.channel-check__record').getAttribute('datetime'));
        await capture('while-history-loads');
        if (width!==320) {
          const ready=page.waitForResponse(response=>response.ok() && new URL(response.url()).pathname===historyPath);
          delayHistory.resolve();
          await ready;
          await page.locator(`[data-channel-entry="${failedDelivery.channelId}"]`).filter({hasText:/^查看当前渠道$/}).waitFor({state:'attached'});
        }
        await currentChannel.getByRole('button',{name:'返回投递详情',exact:true}).click();
        await oneDialog(detail);
        if (width===320) {
          await focus(early);
          await detail.getByText('投递记录读取超时。',{exact:true}).waitFor({timeout:16000});
          assert.ok(await early.isVisible());
          await capture('history-timeout');
          delayHistory.resolve();
          await detail.getByRole('button',{name:'重新读取投递记录',exact:true}).click();
        } else await focus(channelEntry);
      }
      await detail.getByText('发送失败',{exact:true}).waitFor();
      await detail.getByText(/当前渠道的测试已由服务接受/).waitFor();
      if (values.recovery) {
        await channelEntry.scrollIntoViewIfNeeded();
        const detailScroll=await detail.locator('.modal__body').evaluate(node=>node.scrollTop);
        await channelEntry.click();
        await oneDialog(currentChannel);
        await currentChannel.getByText('邮件服务已接受',{exact:true}).waitFor();
        const edit=currentChannel.getByRole('button',{name:'编辑渠道',exact:true});
        await edit.click();
        const form=page.getByRole('dialog',{name:'编辑邮件渠道',exact:true});
        await oneDialog(form);
        if(verifyChannelChange) {
          await form.getByLabel('渠道名称',{exact:true}).fill('隔离验证邮件渠道');
          const response=page.waitForResponse(response=>response.request().method()==='PATCH' && new URL(response.url()).pathname===channelPath);
          await form.getByRole('button',{name:'保存渠道',exact:true}).click();
          const result=await response;
          assert.equal(result.status(),200);
          const saved=await result.json();
          await oneDialog(currentChannel);
          await currentChannel.getByText('配置已更改',{exact:true}).waitFor();
          const test=page.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname===channelPath+'/test');
          await currentChannel.getByRole('button',{name:'发送测试邮件',exact:true}).click();
          const reply=await test;
          assert.equal(reply.status(),200);
          assert.deepEqual(reply.request().postDataJSON(),{version:saved.version});
          const receipt=await reply.json();
          assert.equal(receipt.deliveries[0].status,'accepted');
          await page.waitForFunction(node=>node.textContent==='邮件服务已接受',await channelStatus.elementHandle());
        } else {
          await form.getByRole('button',{name:'返回当前渠道',exact:true}).click();
          await focus(edit);
        }
        await capture('current-channel');
        await currentChannel.getByRole('button',{name:'返回投递详情',exact:true}).click();
        await oneDialog(detail);
        await focus(channelEntry);
        assert.ok(Math.abs(await detail.locator('.modal__body').evaluate(node=>node.scrollTop)-detailScroll)<=1);
        await detail.getByText('发送失败',{exact:true}).waitFor();
      }
      await detail.getByRole('button',{name:'重试投递',exact:true}).click();
      const retry = detail.getByRole('group',{name:'核对重试投递'});
      await retry.getByText(/^收件人 /).waitFor();
      await retry.getByRole('button',{name:'取消',exact:true}).click();
      const channelWrites=verifyChannelChange?[{path:channelPath,method:'PATCH'},{path:channelPath+'/test',method:'POST'}]:[];
      assert.deepEqual(writes,channelWrites,'Reviewing a historical retry does not create another delivery');
      await detail.getByRole('button',{name:'返回触发记录',exact:true}).click();
      await oneDialog(reminders);
      await focus(row);

      if (verifyArchive) {
        await row.click();
        await detail.getByRole('button',{name:'归档记录',exact:true}).click();
        await detail.getByText(/已归档$/).waitFor();
        await detail.getByRole('button',{name:'返回触发记录',exact:true}).click();
        await reminders.getByText('当前筛选没有需处理的记录',{exact:true}).waitFor();
        await focus(reminders.getByRole('status'));
        await reminders.getByRole('button',{name:'关闭对话框',exact:true}).click();
        await bell.click();
        await oneDialog(reminders);
        assert.equal(await rules.getAttribute('aria-selected'),'true','An empty issue inbox opens rules');
        await records.click();
        assert.equal(await issueFilter.getAttribute('aria-pressed'),'false');
        await reminders.getByRole('button',{name:'预览报告',exact:true}).waitFor();
        await reminders.getByText('筛选记录',{exact:true}).click();
        await reminders.getByRole('button',{name:'已归档',exact:true}).click();
        await row.click();
        await detail.getByText('发送失败',{exact:true}).waitFor();
        await detail.getByRole('button',{name:'恢复到收件箱',exact:true}).click();
        await detail.getByText(/· 收件箱$/).waitFor();
        await detail.getByRole('button',{name:'返回触发记录',exact:true}).click();
        await oneDialog(reminders);
        assert.deepEqual(writes,[...channelWrites,{path:viewPath,method:'PATCH'},{path:viewPath,method:'PATCH'}]);
      }
      await reminders.getByRole('button',{name:'关闭对话框',exact:true}).click();
      await focus(bell);
      if (values.recovery && width===390) {
        const settingsButton=page.getByRole('button',{name:'设置',exact:true});
        await settingsButton.click();
        const settings=page.getByRole('dialog',{name:'设置',exact:true});
        const tile=settings.getByRole('article',{name:channelName,exact:true});
        await tile.getByText('邮件服务已接受',{exact:true}).waitFor();
        const openTest=tile.getByRole('button',{name:'查看这次测试',exact:true});
        await openTest.click();
        const receipt=page.getByRole('dialog').filter({has:page.getByRole('button',{name:'返回设置',exact:true})});
        await receipt.getByText('渠道已接受',{exact:true}).waitFor();
        await receipt.getByRole('button',{name:'返回设置',exact:true}).click();
        await focus(openTest);
        await settings.getByRole('button',{name:'关闭对话框',exact:true}).click();
        await focus(settingsButton);
      }
      assert.deepEqual(errors,[]);
      console.log(JSON.stringify({width,height,opensPending:true,separateReceipts:true,ruleTabPreserved:true,
        focusRestored:true,archivedAndRestored:verifyArchive,channelRecovery:!!values.recovery,
        historyTimeout:!!values.recovery && width===320,channelEditAndTest:verifyChannelChange,writes:writes.length}));
    } finally {
      if (!page.isClosed()) await page.unrouteAll({behavior:'ignoreErrors'});
      await context.close();
    }
  }
} finally {
  await browser.close();
}
