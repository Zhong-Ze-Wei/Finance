import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Channel, ChannelTestRecord, Dashboard, Rule } from '../shared/contracts.ts';
import { channelChoices, changeChannelSelection, mergeChannelSelections, notificationDeliveryNotice, notificationPlan, ruleDeliveryStatus } from '../web/channel-selection.ts';
import { createApplication } from './app.ts';
import { getSettings, saveSettings } from './domain.ts';
import { seedDemo } from './engine.ts';
import { Store } from './store.ts';

const channels: Channel[] = [
  { id: 'mail', name: '我的邮件', kind: 'email', enabled: true, config: { preview: false }, version: 1 },
  { id: 'preview', name: '邮件预览', kind: 'email', enabled: true, config: { preview: true }, version: 1 },
  { id: 'paused', name: '已停用邮件', kind: 'email', enabled: false, config: {}, version: 1 },
  { id: 'unused', name: '未选择停用渠道', kind: 'webhook', enabled: false, config: {}, version: 1 },
];

function testReceipt(version: number, status: 'failed' | 'unknown' | 'accepted' = 'failed'): ChannelTestRecord {
  return {
    event:{id:'test',kind:'test',title:'测试',body:'',occurredAt:'2026-11-18T05:00:00Z',evidence:{channelVersion:version},channelIds:['mail']},
    delivery:{id:'d',status,attempts:1,lastError:'private provider text'},
  };
}

test('re-reading a changed rule preserves only explicit channel edits and retains concurrent selections', () => {
  assert.deepEqual(mergeChannelSelections(['old','unchanged'],['unchanged','mine'],['old','other']),['other','mine']);
  assert.deepEqual(mergeChannelSelections([],['mine'],['mine','other']),['mine','other']);
  assert.deepEqual(mergeChannelSelections(['old'],[],['old','other']),['other']);
  assert.deepEqual(mergeChannelSelections(['old'],['old'],[]),[]);
});

test('rule delivery names live channels, distinguishes preview, and ignores tests of a previous configuration', () => {
  const failure = testReceipt;
  assert.deepEqual(ruleDeliveryStatus(channels,[],{mail:failure(1)}),{label:'仅记录，不发送',caution:[],destinations:[]});
  assert.equal(ruleDeliveryStatus(channels,['preview']).label,'仅预览，不外发');
  assert.equal(ruleDeliveryStatus(channels,['paused','missing']).label,'渠道不可用，仅记录');
  assert.deepEqual(ruleDeliveryStatus(channels,['mail','mail','preview','paused'],{mail:failure(1)}),{
    label:'尝试发送：我的邮件',caution:['我的邮件：最近测试失败','1 个渠道不可用','1 个渠道仅预览'],destinations:['我的邮件'],
  });
  assert.deepEqual(ruleDeliveryStatus(channels,['mail'],{mail:failure(2)}),{label:'尝试发送：我的邮件',caution:[],destinations:['我的邮件']});
});

test('dashboard delivery notice counts only active dependents without exposing raw provider text', () => {
  const active = {id:'active',mode:'cross',enabled:true,channelIds:['mail','mail']} as const;
  const rules = [{...active,channelIds:['mail','mail']},
    {id:'complete',mode:'once' as const,enabled:true,channelIds:['mail','missing']},
    {...active,id:'disabled',enabled:false,channelIds:['paused']},
    {...active,id:'preview',channelIds:['preview']},
    {...active,id:'record-only',channelIds:[]}];
  const input = {channels,rules,states:new Map([['complete',{fired:true}]]),settings:{reportEnabled:false,reportChannelIds:['paused']}};
  assert.equal(notificationDeliveryNotice({...input,tests:{mail:testReceipt(1)}}),'1 条启用提醒关联的渠道最近测试失败。');
  assert.equal(notificationDeliveryNotice({...input,tests:{mail:testReceipt(2)}}),null);
  assert.equal(notificationDeliveryNotice({...input,tests:{mail:testReceipt(1,'accepted')}}),null);
  assert.equal(notificationDeliveryNotice({...input,tests:{mail:testReceipt(1,'unknown')},settings:{...input.settings,reportEnabled:true}}),
    '1 条启用提醒和定时报告关联的渠道最近测试结果未知、已停用或不可用。');
});

test('停用和已移除的已选渠道仍可见可解绑，不自动移除已有配置', () => {
  const selected = ['paused', 'missing'];
  const choices = channelChoices(channels, selected);
  assert.deepEqual(choices.map(choice => choice.id), ['mail', 'preview', 'paused', 'missing']);
  assert.equal(choices.find(choice => choice.id === 'paused')?.selected, true);
  assert.equal(choices.find(choice => choice.id === 'missing')?.missing, true);
  assert.deepEqual(selected, ['paused', 'missing']);
  const unlinked = changeChannelSelection(selected, 'paused', false);
  assert.deepEqual(unlinked, ['missing']);
  assert.equal(channelChoices(channels, unlinked).some(choice => choice.id === 'paused'), false);
  assert.deepEqual(changeChannelSelection(unlinked, 'missing', false), []);
});

test('提醒预览区分真实发送、仅预览、停用和已移除渠道，重复ID不重复计数', () => {
  const plan = notificationPlan(channels, ['mail', 'mail', 'preview', 'paused', 'missing']);
  assert.deepEqual({ sending: plan.sending, preview: plan.preview, unavailable: plan.unavailable }, { sending: 1, preview: 1, unavailable: 2 });
  assert.match(plan.description, /1 个已启用渠道/);
  const unavailable = notificationPlan(channels, ['preview', 'paused']);
  assert.equal(unavailable.sending, 0);
  assert.match(unavailable.description, /只记录，不发送通知/);
  assert.match(unavailable.description, /仅保存预览/);
  assert.match(unavailable.description, /已停用或不可用/);
  assert.equal(notificationPlan(channels, []).description, '只记录，不发送通知。');
});

test('HTTP回归：停用被规则和日报引用的渠道后，可通过选择器解绑并删除，无外部通知', async () => {
  const store = new Store(); seedDemo(store);
  saveSettings(store, { ...getSettings(store), reportChannelIds: ['demo:email'] });
  const { app } = createApplication({ store });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function request(path: string, method = 'GET', body?: unknown, status = 200) {
    const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json(); assert.equal(response.status, status, JSON.stringify(result)); return result;
  }
  try {
    const channel = await request('/channels/demo:email', 'PATCH', { version: 1, enabled: false }) as Channel;
    let dashboard = await request('/dashboard') as Dashboard;
    assert.equal(channel.enabled, false);
    await request(`/channels/demo:email?version=${channel.version}`, 'DELETE', undefined, 409);
    for (const rule of dashboard.rules) {
      assert.equal(channelChoices(dashboard.channels, rule.channelIds).find(choice => choice.id === channel.id)?.selected, true);
      await request(`/rules/${rule.id}`, 'PATCH', { version: rule.version, channelIds: changeChannelSelection(rule.channelIds, channel.id, false) });
    }
    // Report references remain protected until that form also explicitly unlinks them.
    await request(`/channels/demo:email?version=${channel.version}`, 'DELETE', undefined, 409);
    assert.equal(channelChoices(dashboard.channels, dashboard.settings.reportChannelIds)[0]?.selected, true);
    await request('/settings', 'PUT', { reportChannelIds: changeChannelSelection(dashboard.settings.reportChannelIds, channel.id, false) });
    await request(`/channels/demo:email?version=${channel.version}`, 'DELETE');
    dashboard = await request('/dashboard') as Dashboard;
    assert.equal(dashboard.channels.length, 0);
    assert.deepEqual(dashboard.settings.reportChannelIds, []);
    assert.ok(store.list<Rule>('rules').every(rule => rule.channelIds.length === 0));
    assert.equal(store.list('deliveries').length, 0);
    assert.equal(store.list('deliveryAttempts').length, 0);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); }
});
