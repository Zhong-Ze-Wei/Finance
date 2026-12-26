import { Check, ChevronRight, CircleAlert, Clock3, LoaderCircle, Pencil, Send } from 'lucide-react';
import type { Channel, ChannelTestRecord, Delivery, EmailConnectionCheck, EventRecord } from '../shared/contracts.ts';
import { api, dateTime, json } from './api.ts';
import { canOpenEmailJsSecurity, EmailJsSecurityLink } from './EmailJsSecurity.tsx';
import { latestChannelReceipt, type ChannelTest } from './channel-test.ts';

export type AccountCheck = {version:number;message:string};

export async function testChannel(channel: Channel): Promise<ChannelTest> {
  const result = await api<{event:EventRecord;deliveries:Delivery[];reused?:boolean}>(`/channels/${encodeURIComponent(channel.id)}/test`, json({version:channel.version}));
  const delivery = result.deliveries.find(item=>item.channelId===channel.id);
  return {
    version:channel.version, event:result.event, delivery, reused:result.reused,
    error:delivery ? undefined : '未收到测试投递记录，请到提醒记录核对。',
  };
}

export async function checkEmailChannel(channel: Channel): Promise<AccountCheck> {
  const response = await api<EmailConnectionCheck>(`/channels/${encodeURIComponent(channel.id)}/emailjs-check`, json({version:channel.version}));
  return {version:channel.version,message:emailCheckMessage(response)};
}

export function testResultText(delivery?: ChannelTestRecord['delivery'], isEmail = false) {
  switch (delivery?.status) {
    case 'accepted': return isEmail ? '邮件服务已接受测试消息，请核对收件箱。' : '服务已受理，请到接收设备或应用核对。';
    case 'preview': return '已生成预览，没有向外发送。';
    case 'failed': return delivery.lastError || '测试投递失败。';
    case 'unknown': return delivery.lastError || '投递结果未知，请核对收件情况。';
    case 'sending': return '正在发送测试消息。';
    default: return '测试消息等待发送。';
  }
}

const testLabels: Partial<Record<Delivery['status'], string>> = {
  accepted: '渠道已接受', preview: '已生成预览', failed: '发送失败', unknown: '投递未知', pending: '等待发送', sending: '发送中',
};

function emailCheckMessage(result: EmailConnectionCheck) {
  if (result.status === 'verified') return result.matchingSuccessfulSend
    ? '账户核对通过，最近 20 条历史中有当前服务及模板的成功记录。当前配置的发信结果见上方测试回执。'
    : '账户密钥可读取历史，但最近 20 条里没有当前服务及模板的成功记录。请核对模板与非浏览器 API 权限。';
  if (result.status === 'private_key_missing') return '读取历史需要 Private Key。本次未调用 EmailJS，也未发送邮件。';
  if (result.status === 'rejected') return '历史接口拒绝了当前请求。请核对账户密钥和权限；这不能判定发信接口是否可用。';
  if (result.status === 'limited') return 'EmailJS 暂时限制了请求频率，请稍后再试。';
  return '暂时无法从 EmailJS 读取历史，请稍后再试。';
}

export default function ChannelConnection({channel,saved,local,account,busy,demoMode,onTest,onCheck,onEdit,onOpenTestEvent}: {
  channel:Channel; saved?:ChannelTestRecord; local?:ChannelTest; account?:AccountCheck; busy:string; demoMode:boolean;
  onTest:()=>void; onCheck:()=>void; onEdit:(channel:Channel,trigger:HTMLButtonElement)=>void;
  onOpenTestEvent?:(event:EventRecord,trigger:HTMLButtonElement)=>void;
}) {
  const active = local?.version === channel.version ? local : undefined;
  const newest = latestChannelReceipt(channel.version, saved, active);
  const event = newest?.event;
  const delivery = newest?.delivery;
  const email = channel.kind === 'email';
  const emailJs = email && !channel.config.preview && channel.config.transport === 'emailjs' && !demoMode;
  const running = busy === channel.id;
  const oldSettings = event && event.evidence.channelVersion !== channel.version;
  const checking = busy === `check:${channel.id}`;
  const showEmailRecovery = !running && !oldSettings && canOpenEmailJsSecurity(channel, delivery);
  const rejected = showEmailRecovery && delivery?.lastError?.startsWith('EmailJS 返回 HTTP 403');
  const tone = !running && !oldSettings && delivery?.status === 'accepted' ? 'accepted'
    : !running && !oldSettings && (delivery?.status === 'unknown' || delivery?.status === 'failed') ? 'attention' : 'neutral';
  const label = running ? '正在测试' : oldSettings ? '配置已更改' : rejected ? '发信被拒（403）'
    : tone === 'accepted' && channel.kind === 'email' ? '邮件服务已接受'
    : delivery ? testLabels[delivery.status] : event ? '等待回执' : '尚未测试';
  const description = running ? '正在等待发送结果。'
    : oldSettings ? '请重新测试当前配置。'
      : rejected ? '核对 EmailJS 的非浏览器 API 权限，再发一封测试邮件。'
        : tone === 'accepted' && email ? '收件情况以邮箱为准。'
          : event ? testResultText(delivery, email) : undefined;
  const StatusIcon = tone === 'attention' ? CircleAlert : tone === 'accepted' ? Check : running ? LoaderCircle : Clock3;
  return <>
    <div className="channel-check" data-tone={tone}>
      <StatusIcon size={20} aria-hidden="true" className={running ? 'channel-check__icon spin' : 'channel-check__icon'} />
      <div role="status" className="channel-check__summary">
        <span>{email && !channel.config.preview ? '最近测试邮件' : '最近连接测试'}</span>
        <strong className="channel-check__status">{label}</strong>
        {description && <p>{description}</p>}
        {!running && active?.reused && event?.id === active.event?.id && <p>已使用上一次测试结果。</p>}
      </div>
      {event && !running && (onOpenTestEvent ? <button className="text-button channel-check__record" aria-label="查看这次测试" onClick={click=>onOpenTestEvent?.(event,click.currentTarget)}><time dateTime={event.occurredAt}>{dateTime(event.occurredAt)}</time><ChevronRight size={15}/></button>
        : <time className="channel-check__record" dateTime={event.occurredAt}>{dateTime(event.occurredAt)}</time>)}
      {active?.error && !running && <p role="alert" className="channel-check__error">这次测试请求失败。{active.error}</p>}
    </div>
    <div className="channel-check__actions">
      {showEmailRecovery && <EmailJsSecurityLink className="button button--primary" />}
      <button className={`button${showEmailRecovery ? '' : ' button--primary'}`} disabled={Boolean(busy) || !channel.enabled} onClick={onTest}>{running ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}{demoMode || channel.config.preview ? '测试预览' : email ? '发送测试邮件' : '发送测试'}</button>
      <button className="button button--ghost" onClick={event=>onEdit(channel,event.currentTarget)}><Pencil size={15}/>编辑渠道</button>
    </div>
    {emailJs && <details className="channel-recovery">
      <summary>EmailJS 权限与账户</summary>
      <p>在 Account → Security 的 API Settings 中开启 Allow EmailJS API for non-browser applications，再点该栏的 Save Changes。启用 Use Private Key 时，Finance 需要保存同一账户的 Private Key。</p>
      <div className="channel-recovery__actions">
        {!showEmailRecovery && <EmailJsSecurityLink className="text-button" />}
        <button className="text-button" disabled={Boolean(busy)} onClick={onCheck}>{checking ? '正在核对账户…' : '核对账户（不发邮件）'}</button>
        {showEmailRecovery && <button className="text-button" onClick={event=>onEdit({...channel,config:{...channel.config,transport:'smtp'}},event.currentTarget)}>改用 SMTP</button>}
      </div>
      {account?.version === channel.version && <p className="channel-recovery__result" role="status">{account.message}</p>}
    </details>}
  </>;
}
