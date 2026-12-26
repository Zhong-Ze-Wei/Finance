import { useContext } from 'react';
import {
  BellRing, Bot, ChevronRight, Globe, Mail, MessagesSquare, MessageCircle, Radio, Send,
  Smartphone, Webhook, type LucideIcon,
} from 'lucide-react';
import { channelNames, type ChannelKind } from '../shared/channels.ts';
import { ChannelAccess } from './channel-access.ts';

const catalog: Record<ChannelKind, {icon:LucideIcon; hint:string; color:string}> = {
  webpush: { icon: BellRing, hint: '免注册，手机或电脑直接收', color: 'var(--accent)' },
  pushplus: { icon: MessageCircle, hint: '公众号接收，需在 PushPlus 实名', color: '#25985c' },
  email: { icon: Mail, hint: '邮箱授权码或 EmailJS', color: '#4882c4' },
  serverchan: { icon: Radio, hint: '支持 Turbo 和 Server酱³', color: '#cc7634' },
  bark: { icon: Smartphone, hint: 'iPhone 专用推送', color: '#b08033' },
  ntfy: { icon: Globe, hint: '订阅一个随机主题', color: '#477da4' },
  telegram: { icon: Send, hint: '机器人私聊或群组', color: '#309acb' },
  wecom: { icon: MessagesSquare, hint: '企业微信群机器人', color: '#417acf' },
  feishu: { icon: Bot, hint: '群机器人，支持加签', color: '#7262cc' },
  webhook: { icon: Webhook, hint: '接收事件 JSON', color: 'var(--muted)' },
};

export function ChannelIcon({ kind, size=19 }: { kind:ChannelKind; size?:number }) {
  const Icon = catalog[kind]?.icon ?? Webhook;
  return <Icon aria-hidden="true" size={size}/>;
}

export function ChannelCatalog({ choose }: { choose:(kind:ChannelKind, trigger:HTMLButtonElement)=>void }) {
  const {member} = useContext(ChannelAccess);
  const group = (title:string, kinds:ChannelKind[]) => <section className="nc-family">
    <h3>{title}</h3>
    <div>{kinds.filter(k=>!member || k!=='webhook').map(kind=>
      <button type="button" key={kind} className="nc-choice" onClick={e=>choose(kind,e.currentTarget)}>
        <span className="nc-icon" style={{color: catalog[kind].color}}><ChannelIcon kind={kind}/></span>
        <span><strong>{channelNames[kind]}</strong><small>{catalog[kind].hint}</small></span>
        <ChevronRight size={15} aria-hidden="true"/>
      </button>)}</div>
  </section>;
  return <div className="nc-catalog">
    {group('常用方式', ['webpush','pushplus','email','serverchan'])}
    {group('手机应用', ['bark','ntfy'])}
    {group('群聊与服务', ['wecom','feishu','telegram','webhook'])}
  </div>;
}
