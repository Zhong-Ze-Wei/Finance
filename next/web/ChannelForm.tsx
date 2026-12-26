import { useContext, useRef, useState, type FormEvent } from 'react';
import { Check, CircleAlert, LoaderCircle, Plug, Send, ShieldCheck } from 'lucide-react';
import type { Channel, SmtpConnectionCheck } from '../shared/contracts.ts';
import { api, ApiError, json } from './api.ts';
import { isPushKind, channelNames, financeSite, type ChannelKind } from '../shared/channels.ts';
import { ChannelAccess } from './channel-access.ts';
import { ChannelCatalog, ChannelIcon } from './ChannelCatalog.tsx';
import { ChannelGuide, MailPresets, PushFields } from './ChannelGuide.tsx';
import { browserBlocker, connectBrowser } from './browser-notifications.ts';
import { testChannel, testResultText } from './ChannelConnection.tsx';
import type { ChannelTest } from './channel-test.ts';
import ChoiceGroup from './ChoiceGroup.tsx';
import { EmailJsSecurityLink } from './EmailJsSecurity.tsx';
import { ErrorBox, Field, Modal } from './components.tsx';

const smtpCheckMessages: Record<SmtpConnectionCheck['status'], string> = {
  verified: '已连接 SMTP 服务器并通过所需认证。保存后可发送测试邮件，核对收件箱。',
  auth_rejected: 'SMTP 拒绝登录。请核对用户名，并使用邮件服务提供的 SMTP 授权码。',
  tls_failed: '无法建立加密连接。请核对端口和加密方式。',
  unavailable: '服务器未完成 SMTP 连接。请核对服务器地址、端口及云服务器的出站连接。',
};

type FormProps = { channel?: Channel; initialKind?: ChannelKind; onClose: () => void; onSaved: (channel: Channel) => void; backLabel?:string };

export function ChannelForm({ channel, initialKind, onClose, onSaved, backLabel }: FormProps) {
  const [kind, choose] = useState(channel?.kind ?? initialKind);
  const [saved, remember] = useState(channel);
  const [result, show] = useState<ChannelTest>();
  const [testing, setTesting] = useState(false);
  const finish = () => {
    if (testing) return;
    if (saved && saved !== channel) onSaved(saved);
    onClose();
  };
  async function test(current:Channel) {
    remember(current);
    setTesting(true);
    show({version:current.version});
    try { show(await testChannel(current)); }
    catch (e) { show({version:current.version,error:e instanceof ApiError ? e.message : '测试请求没有返回，请先在测试历史中核对结果。'}); }
    finally { setTesting(false); }
  }
  if (saved && result) {
    const status = result.delivery?.status;
    const problem = result.error || status==='failed' || status==='unknown';
    const completed = status==='accepted' || status==='preview';
    const Icon = testing ? LoaderCircle : problem ? CircleAlert : completed ? Check : Send;
    return <Modal title="渠道已保存" variant="center" className="modal--channel-form" onClose={finish}>
      <div className="nc-receipt">
        <div role="status"><Icon size={26} className={testing?'spin':''}/><h3>{saved.name}</h3>
          <p>{testing?'正在请求测试回执…':result.error || testResultText(result.delivery,saved.kind==='email')}</p>
          {result.reused && <p>30 秒内使用同一条测试，未重复发送。</p>}
        </div>
        {!testing && <p>{problem?'配置已保存。请先检查接收端和测试历史，避免重复发送。':
          '接下来，在持仓波动、指数点位、提醒规则或定时报告里选中此渠道并保存。已有提醒不会自动改发。'}</p>}
        <div className="modal__actions">
          <button type="button" disabled={testing} className="button" onClick={()=>show(undefined)}>编辑配置</button>
          <button type="button" disabled={testing} className="button button--primary" onClick={finish}>{backLabel || '完成'}</button>
        </div>
      </div>
    </Modal>;
  }
  if (!kind) return <Modal title="添加通知渠道" variant="center" className="modal--channel-form" backLabel={backLabel} onClose={onClose}>
    <ChannelCatalog choose={value=>choose(value)}/>
  </Modal>;
  return <ChannelEditor key={kind} kind={kind} channel={saved}
    backLabel={saved || initialKind ? backLabel : '其他渠道'}
    onClose={saved || initialKind ? finish : ()=>choose(undefined)}
    onSaved={value=>{onSaved(value);onClose();}} onTest={test}/>;
}

function ChannelEditor({ channel, onClose, onSaved, onTest, backLabel, kind }: FormProps & {kind:ChannelKind;onTest:(channel:Channel)=>Promise<void>}) {
  const {demo} = useContext(ChannelAccess);
  const [name, setName] = useState(channel?.name || (kind==='email'?'我的邮件':channelNames[kind]));
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [config, setConfig] = useState<Record<string, unknown>>({ preview: false, port: 587, secure: false,
    ...(kind==='feishu' && {details:!!channel}),
    ...(isPushKind(kind) && {link:new URL(import.meta.env.BASE_URL, location.href).href===financeSite}),
    ...channel?.config, password: '', secret: '', publicKey: '', privateKey: '' });
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [smtpCheck, setSmtpCheck] = useState<{ draft: typeof config; message: string; verified: boolean } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const saved = channel?.config;
  const sameSmtpLogin = Boolean(saved?.passwordConfigured && saved.host && saved.user &&
    saved.host === config.host && saved.user === config.user && Number(saved.port ?? 587) === Number(config.port) &&
    (saved.secure === true) === (config.secure === true));
  const change = (key: string, value: unknown) => setConfig(c => ({ ...c, [key]: value }));
  async function checkSmtp() {
    if (!form.current?.reportValidity() || checking || busy) return;
    const draft = config;
    setChecking(true); setSmtpCheck(null);
    try {
      const { host, port, secure, user, password, from, to } = draft;
      const result = await api<SmtpConnectionCheck>('/channels/smtp-check', json({
        config: { host, port, secure, user, password, from, to },
        ...(channel ? {channelId: channel.id, version: channel.version} : {}),
      }));
      setSmtpCheck({ draft, message: smtpCheckMessages[result.status], verified: result.status === 'verified' });
    } catch (e) {
      setSmtpCheck({ draft, message: (e as Error).message, verified: false });
    } finally {
      setChecking(false);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (checking || busy) return;
    setBusy(true); setError(null);
    const testing = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'test';
    try {
      const settings = kind==='webpush' ? (connect ? await connectBrowser(!!channel) : {}) : config;
      const current = await api<Channel>(channel ? `/channels/${channel.id}` : '/channels',
        json({ name, kind, enabled, config: settings, ...(channel ? { version: channel.version } : {}) }, channel ? 'PATCH' : 'POST'));
      if (testing && enabled) await onTest(current);
      else onSaved(current);
    } catch (e) {
      setError((e as Error).message);
      requestAnimationFrame(()=>form.current?.querySelector('[role="alert"]')?.scrollIntoView({block:'nearest'}));
    } finally { setBusy(false); }
  }
  const title = channel ? '编辑'+channelNames[kind]+'渠道' : '接入'+channelNames[kind];
  const connect = kind==='webpush' && (!channel || !!config.reconnect);
  const blocked = connect && (demo || !!browserBlocker());
  const preview = demo || (kind==='email' && !!config.preview);
  return <Modal title={title} backLabel={backLabel} className="modal--channel-form" variant="center" onClose={() => { if (!busy) onClose(); }}>
    <form ref={form} className="form" onSubmit={submit}>
      <ErrorBox message={error} />
      {demo && <p className="form-note">{kind==='webpush'?'演示模式不绑定设备，请在正式工作区连接。':'演示模式仅生成预览，请勿填写真实凭据。'}</p>}
      {channel ? <details className="nc-match"><summary><ChannelIcon kind={kind} size={16}/> 查看接入步骤</summary><ChannelGuide kind={kind}/></details> :
        <ChannelGuide kind={kind}/>}
      {channel && connect && browserBlocker() && <p className="nc-blocked" role="alert">{browserBlocker()}</p>}
      <div className="channel-form__identity">
        <Field label="渠道名称"><input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></Field>
        {channel && <label className="checkbox"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /><span>启用此渠道</span></label>}
      </div>
      {kind === 'email' ? <>
        <ChoiceGroup label="发送方式" value={config.preview?'preview':config.transport==='emailjs'?'emailjs':'smtp'} onChange={value=>setConfig(c=>({...c,preview:value==='preview',transport:value==='preview'?c.transport:value}))} options={[{value:'smtp',label:'SMTP',detail:'邮箱服务直连'},{value:'emailjs',label:'EmailJS',detail:'复用旧版模板'},{value:'preview',label:'仅预览',detail:'保存记录，不发送'}]}/>
        <Field label="收件人" hint="多个邮箱用英文逗号分隔。"><input value={String(config.to || '')} onChange={e => change('to', e.target.value)} placeholder="you@example.com" required={!config.preview} /></Field>
        {!config.preview && (config.transport === 'emailjs' ? <div className="emailjs-form">
          <aside className="emailjs-form__guide"><ShieldCheck size={18}/><p>在 <EmailJsSecurityLink /> 中允许非浏览器 API 请求。账户开启 Use Private Key 时，填写该账户的 Private Key。</p></aside>
          <fieldset className="emailjs-form__fields"><legend>服务、模板及密钥</legend>
          <div className="form__grid"><Field label="Service ID"><input value={String(config.serviceId || '')} onChange={e => change('serviceId', e.target.value)} required /></Field><Field label="Template ID"><input value={String(config.templateId || '')} onChange={e => change('templateId', e.target.value)} required /></Field><Field label="Public Key" hint={channel?.config.publicKeyConfigured ? '已保存，留空保留。' : '保存在服务器，不返回浏览器。'}><input type="password" autoComplete="new-password" value={String(config.publicKey || '')} onChange={e => change('publicKey', e.target.value)} required={!channel?.config.publicKeyConfigured} /></Field><Field label="Private Key（可选）" hint={channel?.config.privateKeyConfigured ? '已保存，留空保留。' : '仅在 EmailJS 账户启用私钥授权时填写。'}>
            <input type="password" autoComplete="new-password" value={String(config.privateKey ?? '')} onChange={e => change('privateKey', e.target.value)} disabled={config.privateKey === null} />
          </Field></div>
          <details className="emailjs-form__details">
            <summary>模板变量与私钥管理</summary>
            {Boolean(channel?.config.privateKeyConfigured) && <label className="checkbox">
              <input type="checkbox" checked={config.privateKey === null} onChange={e => change('privateKey', e.target.checked ? null : '')} />
              <span>保存时移除已存的 Private Key</span>
            </label>}
            <p className="form-note">收件人用 <code>{'{{to_email}}'}</code>，主题用 <code>{'{{subject}}'}</code>，正文用 <code>{'{{message}}'}</code>。</p>
          </details>
          </fieldset>
        </div> : <>
        <MailPresets config={config} change={change}/>
        <div className="form__grid"><Field label="SMTP 服务器"><input value={String(config.host || '')} onChange={e => change('host', e.target.value)} placeholder="smtp.example.com" required={!config.preview} /></Field><Field label="端口"><input type="number" value={Number(config.port || 587)} onChange={e => change('port', Number(e.target.value))} min={1} max={65535} required /></Field><Field label="用户名"><input autoComplete="off" value={String(config.user || '')} onChange={e => change('user', e.target.value)} placeholder="邮箱地址或服务用户名" /></Field><Field label="密码 / 授权码" hint={sameSmtpLogin ? '留空保留当前账号的授权码。' : '使用邮箱服务提供的 SMTP 授权码。'}><input type="password" autoComplete="new-password" value={String(config.password || '')} onChange={e => change('password', e.target.value)} placeholder={sameSmtpLogin ? '留空保留' : '输入授权码'} required={Boolean(config.user) && !sameSmtpLogin} /></Field></div>
        <Field label="发件人邮箱"><input type="email" value={String(config.from || '')} onChange={e => change('from', e.target.value)} placeholder="alerts@example.com" required={!config.preview} /></Field>
        <label className="checkbox"><input type="checkbox" checked={Boolean(config.secure)} onChange={e => change('secure', e.target.checked)} /><span>使用直接 TLS（通常为 465 端口）</span></label>
        <div className="smtp-check">
          <div><strong>保存前检查 SMTP</strong><p>连接并验证当前配置，不发送邮件。</p></div>
          <button type="button" className="button" disabled={checking || busy} onClick={() => void checkSmtp()}>{checking ? <LoaderCircle className="spin" size={16} /> : <Plug size={16}/>} {checking ? '正在检查…' : '检查连接'}</button>
          {smtpCheck?.draft === config && <p role="status" className={smtpCheck.verified ? 'smtp-check__verified' : 'smtp-check__failed'}>{smtpCheck.message}</p>}
        </div>
        </>)}
      </> : isPushKind(kind) ? <PushFields kind={kind} config={config} change={change} saved={saved}/> : <><Field label={kind === 'feishu' ? '飞书机器人 Webhook 地址' : '接收地址'} hint={channel?.config.urlConfigured ? '地址已保存并隐藏，留空保留现有地址。' : undefined}><input type="password" autoComplete="new-password" value={String(config.url || '')} onChange={e => change('url', e.target.value)} placeholder={channel?.config.urlConfigured ? '留空保持已保存地址' : kind === 'feishu' ? 'https://open.feishu.cn/open-apis/bot/v2/hook/…' : 'https://your-server.example/alerts'} required={!channel?.config.urlConfigured} /></Field><Field label="签名密钥" hint={channel ? '留空保留已保存密钥。' : '用于验证消息来源。'}><input type="password" autoComplete="new-password" value={String(config.secret || '')} onChange={e => change('secret', e.target.value)} /></Field></>}
      {kind==='feishu' && <label className="checkbox"><input type="checkbox" checked={config.details===true} onChange={e=>change('details',e.target.checked)}/>
        <span>在群里发送标题和正文，可能包含持仓、点位或金额</span></label>}
      {channel && <p className="form-note">修改后，指数点位、基金波动和 ETF 订阅需重新确认渠道。</p>}
      <div className="modal__actions nc-actions">
        <button type="submit" value="save" className={'button'+(!enabled?' button--primary':'')} disabled={busy || checking || blocked}>
          {connect?'仅连接':channel || !enabled?'保存渠道':'仅保存'}</button>
        {enabled && <button type="submit" value="test" className="button button--primary" disabled={busy || checking || blocked}>
          {busy ? <LoaderCircle className="spin" size={17} /> : <Send size={17} />}
          {connect?'允许通知并测试':preview?'保存并预览':'保存并测试'}</button>}
      </div>
    </form>
  </Modal>;
}

