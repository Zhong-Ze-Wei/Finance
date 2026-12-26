import { useContext, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy, LockKeyhole, Sparkles } from 'lucide-react';
import { briefOnly, type ChannelKind, type PushKind } from '../shared/channels.ts';
import type { Channel } from '../shared/contracts.ts';
import { Field } from './components.tsx';
import { api, json } from './api.ts';
import { browserBlocker } from './browser-notifications.ts';
import { ChannelAccess } from './channel-access.ts';

function link(label:string, href:string) {
  return <a target="_blank" rel="noreferrer noopener" href={href}>{label}<ArrowUpRight size={13} aria-hidden="true"/></a>;
}

export function ChannelGuide({ kind }: {kind:ChannelKind}) {
  const steps: Record<ChannelKind, ReactNode[]> = {
    webpush: ['在接收通知的设备上操作。手机可先将持仓观察添加到主屏幕。','点击下方按钮，允许系统通知，再核对锁屏或通知中心。'],
    pushplus: [<>微信扫码登录 {link('PushPlus 一对一推送','https://www.pushplus.plus/push1.html')}，关注公众号并在官网完成{link('实名认证','https://www.pushplus.plus/doc/function/verify.html')}。</>,
      <>在官网点「新增消息token」，复制令牌到下方，测试后在微信核对。{link('相同内容有频次限制','https://www.pushplus.plus/doc/guide/use.html')}，密集提醒建议同时选本机通知。</>],
    serverchan: [<>打开 {link('Server酱 Turbo','https://sct.ftqq.com/sendkey')} 或 {link('Server酱³','https://sc3.ft07.com/')}，登录并绑定接收方式。</>,
      '复制 SendKey。粘贴后发送测试，到绑定的微信或应用中核对。'],
    bark: [<>在 iPhone 安装 {link('Bark','https://bark.day.app/')}，打开并允许通知。</>, '复制首页的 api.day.app 推送地址，直接粘贴即可，不用手动截取密钥。'],
    ntfy: [<>打开 {link('ntfy','https://ntfy.sh/')} 或安装应用，使用默认服务器 ntfy.sh。</>,
      '在下方生成并复制随机主题。在 ntfy 里点「＋」订阅同名主题，保持在线，再回来测试。'],
    telegram: [<>在 {link('@BotFather','https://t.me/BotFather')} 发送 /newbot，按提示创建专用机器人。复制令牌到下方。</>,
      '私聊可用下方口令匹配。发到群组时，先将机器人加进群，再填写群组的数字 ID。'],
    wecom: ['在企业微信内部群打开群设置，选择「群机器人」并添加机器人。需要群管理权限时请联系群主。','复制机器人的完整 Webhook 地址。测试消息会发到整个群。'],
    feishu: [<>在飞书群设置里打开「群机器人」，{link('添加自定义机器人','https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot')}。</>,
      '复制 Webhook 地址。启用了签名校验时也要粘贴签名密钥，测试会发到整个群。'],
    email: ['使用自己的邮箱服务发信。在邮箱的账号安全设置里开启 SMTP，生成专用授权码。','选择邮箱预设或手填服务器。先检查连接，再向收件人发送测试。'],
    webhook: ['准备一个可接收 POST 的 HTTPS 地址，返回 2xx 表示接受。','请求包含完整事件及依据。只使用可信的接收端，可设置共享密钥校验签名。'],
  };
  const blocked = kind==='webpush' && browserBlocker();
  return blocked ? <p role="status" className="nc-blocked">{blocked}</p> :
    <ol className="nc-steps">{steps[kind].map((step,index)=><li key={index}><span>{index+1}</span><div>{step}</div></li>)}</ol>;
}

type Props = { config:Channel['config']; change:(key:string,value:unknown)=>void; saved?:Channel['config'] };
const fields: Record<Exclude<PushKind,'webpush'>, [string, string]> = {
  pushplus: ['PushPlus 令牌','粘贴消息令牌或用户令牌'],
  serverchan: ['SendKey','SCT… 或 sctp…'],
  bark: ['设备地址或密钥','https://api.day.app/…'],
  ntfy: ['订阅主题','请使用随机主题'],
  wecom: ['群机器人 Webhook','https://qyapi.weixin.qq.com/…'],
  telegram: ['机器人令牌','BotFather 提供的 token'],
};

function CopyButton({value,label}: {value:string;label:string}){
  const [status,set]=useState('');
  return <button type="button" className="button" onClick={async()=>{
    try {await navigator.clipboard.writeText(value);set('已复制');} catch {set('请长按选择复制');}
  }}>{status==='已复制'?<Check size={15}/>:<Copy size={15}/>}{status||label}</button>;
}

function randomHex(bytes:number) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
}

function TelegramMatch({config,change,saved}:Props) {
  const {demo} = useContext(ChannelAccess);
  const [phrase]=useState(()=>'/start finance_'+randomHex(12));
  const [busy,setBusy]=useState(false);
  const [message,show]=useState('');
  async function match(){
    setBusy(true);show('');
    try {
      const result=await api<{destination:string}>('/channels/telegram-match',json({secret:config.secret,phrase}));
      change('destination',result.destination);
      show('已匹配私聊。保存并测试后，请回到 Telegram 核对。');
    } catch(e) {show((e as Error).message);} finally {setBusy(false);}
  }
  return <>
    {!demo && !saved?.destinationConfigured && <details className="nc-match">
      <summary>不知道私聊 ID？用口令匹配</summary>
      <p>向刚创建的专用机器人私发下方整句，10 分钟内点击匹配。系统只读近期更新来匹配私聊，不保存聊天内容。已有 Webhook 时请手填。</p>
      <code>{phrase}</code>
      <div className="nc-inline"><CopyButton value={phrase} label="复制口令"/><button className="button" type="button" disabled={!config.secret || busy} onClick={()=>void match()}>{busy?'匹配中…':'匹配私聊'}</button></div>
      {message && <p role="status">{message}</p>}
    </details>}
    <Field label="会话 ID" hint={saved?.destinationConfigured?'已保存，留空保留。':'私聊或群组的数字 ID，群组可能带负号。'}>
      <input autoComplete="off" required={!saved?.destinationConfigured} value={String(config.destination || '')} onChange={e=>change('destination',e.target.value.trim())}/>
    </Field>
  </>;
}

export function PushFields({kind,config,change,saved}:Props & {kind:PushKind}) {
  const secret = String(config.secret || '');
  return <>
    {kind==='webpush' ? saved?.deviceConfigured && <label className="checkbox">
      <input type="checkbox" checked={!!config.reconnect} onChange={e=>change('reconnect',e.target.checked)}/>
      <span>用当前设备重新连接，替换此渠道的原订阅</span>
    </label> : <>
      <Field label={fields[kind][0]} hint={saved?.secretConfigured?'已保存在服务端，留空保留。':undefined}>
        <input type={kind==='ntfy'?'text':'password'} autoComplete="new-password" required={!saved?.secretConfigured}
          spellCheck={false} autoCapitalize="none" maxLength={1024} placeholder={saved?.secretConfigured?'留空保留':fields[kind][1]}
          value={secret} onChange={e=>change('secret',e.target.value.trim())}/>
      </Field>
      {kind==='ntfy' && <div className="nc-inline">
        <button type="button" className="button" onClick={()=>change('secret','fin-'+randomHex(16))}><Sparkles size={15}/>生成随机主题</button>
        {secret && <CopyButton key={secret} value={secret} label="复制主题"/>}
      </div>}
      {kind==='telegram' && <TelegramMatch config={config} change={change} saved={saved}/>}
    </>}
    <div className="nc-privacy">
      <p><LockKeyhole size={15}/>{kind==='ntfy'?'公共主题可能被他人订阅。请勿使用姓名或邮箱，通知只提示有更新。':
        kind==='webpush'?'锁屏隐藏资产信息。退出登录后仍能收到提示，共用设备请停用渠道。':'默认只提示有新通知。凭据保存在服务端，建议使用可单独撤销的专用凭据。'}</p>
      {!briefOnly(kind) && <label className="checkbox"><input type="checkbox" checked={config.details===true} onChange={e=>change('details',e.target.checked)}/>
        <span>发送标题和正文，可能包含持仓、点位或金额</span></label>}
    </div>
  </>;
}

export function MailPresets({ config, change }:Props) {
  const presets = [['QQ','smtp.qq.com',465],['163','smtp.163.com',465],['126','smtp.126.com',465],['Gmail','smtp.gmail.com',465],['Outlook','smtp.office365.com',587],['iCloud','smtp.mail.me.com',587]] as const;
  return <div className="nc-inline nc-presets" role="group" aria-label="邮箱服务器预设">{presets.map(([name,host,port])=>
    <button type="button" key={host} aria-pressed={config.host===host} onClick={()=>{
      if(config.host!==host)change('password','');
      change('host',host);change('port',port);change('secure',port===465);
    }}>{name}</button>)}</div>;
}
