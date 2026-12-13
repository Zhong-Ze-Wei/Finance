import { useRef, useState, type FormEvent } from 'react';
import { Check, LoaderCircle, Plug, ShieldCheck } from 'lucide-react';
import type { Channel, SmtpConnectionCheck } from '../shared/contracts.ts';
import { api, json } from './api.ts';
import ChoiceGroup from './ChoiceGroup.tsx';
import { EmailJsSecurityLink } from './EmailJsSecurity.tsx';
import { ErrorBox, Field, Modal } from './components.tsx';

const smtpCheckMessages: Record<SmtpConnectionCheck['status'], string> = {
  verified: '已连接 SMTP 服务器并通过所需认证。保存后可发送测试邮件，核对收件箱。',
  auth_rejected: 'SMTP 拒绝登录。请核对用户名，并使用邮件服务提供的 SMTP 授权码。',
  tls_failed: '无法建立加密连接。请核对端口和加密方式。',
  unavailable: '服务器未完成 SMTP 连接。请核对服务器地址、端口及云服务器的出站连接。',
};

export function ChannelForm({ channel, onClose, onSaved, backLabel }: { channel?: Channel; onClose: () => void; onSaved: (channel: Channel) => void; backLabel?:string }) {
  const [name, setName] = useState(channel?.name || '我的邮件');
  const [kind, setKind] = useState<Channel['kind']>(channel?.kind || 'email');
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [config, setConfig] = useState<Record<string, unknown>>({ preview: false, port: 587, secure: false, ...channel?.config, password: '', secret: '', publicKey: '', privateKey: '' });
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
    try { const saved = await api<Channel>(channel ? `/channels/${channel.id}` : '/channels', json({ name, kind, enabled, config, ...(channel ? { version: channel.version } : {}) }, channel ? 'PATCH' : 'POST')); onSaved(saved); onClose(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const title = channel ? `编辑${kind === 'email' ? '邮件' : kind === 'feishu' ? '飞书' : ' Webhook '}渠道` : '添加通知渠道';
  return <Modal title={title} backLabel={backLabel} className="modal--channel-form" variant="center" onClose={() => { if (!busy) onClose(); }}>
    <form ref={form} className="form" onSubmit={submit}>
      <ErrorBox message={error} />
      {!channel && <ChoiceGroup label="渠道类型" value={kind} onChange={value=>{setKind(value);setName(value==='email'?'我的邮件':value==='feishu'?'飞书群':'我的 Webhook');}} options={[{value:'email',label:'邮件'},{value:'webhook',label:'Webhook'},{value:'feishu',label:'飞书'}]}/>}
      <div className="channel-form__identity">
        <Field label="渠道名称"><input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></Field>
        <label className="checkbox"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /><span>启用此渠道</span></label>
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
        <div className="form__grid"><Field label="SMTP 服务器"><input value={String(config.host || '')} onChange={e => change('host', e.target.value)} placeholder="smtp.example.com" required={!config.preview} /></Field><Field label="端口"><input type="number" value={Number(config.port || 587)} onChange={e => change('port', Number(e.target.value))} min={1} max={65535} required /></Field><Field label="用户名"><input autoComplete="off" value={String(config.user || '')} onChange={e => change('user', e.target.value)} placeholder="邮箱地址或服务用户名" /></Field><Field label="密码 / 授权码" hint={sameSmtpLogin ? '留空保留当前账号的授权码。' : '使用邮箱服务提供的 SMTP 授权码。'}><input type="password" autoComplete="new-password" value={String(config.password || '')} onChange={e => change('password', e.target.value)} placeholder={sameSmtpLogin ? '留空保留' : '输入授权码'} required={Boolean(config.user) && !sameSmtpLogin} /></Field></div>
        <Field label="发件人邮箱"><input type="email" value={String(config.from || '')} onChange={e => change('from', e.target.value)} placeholder="alerts@example.com" required={!config.preview} /></Field>
        <label className="checkbox"><input type="checkbox" checked={Boolean(config.secure)} onChange={e => change('secure', e.target.checked)} /><span>使用直接 TLS（通常为 465 端口）</span></label>
        <div className="smtp-check">
          <div><strong>保存前检查 SMTP</strong><p>连接并验证当前配置，不发送邮件。</p></div>
          <button type="button" className="button" disabled={checking || busy} onClick={() => void checkSmtp()}>{checking ? <LoaderCircle className="spin" size={16} /> : <Plug size={16}/>} {checking ? '正在检查…' : '检查连接'}</button>
          {smtpCheck?.draft === config && <p role="status" className={smtpCheck.verified ? 'smtp-check__verified' : 'smtp-check__failed'}>{smtpCheck.message}</p>}
        </div>
        </>)}
      </> : <><Field label={kind === 'feishu' ? '飞书机器人 Webhook 地址' : '接收地址'} hint={channel?.config.urlConfigured ? '地址已保存并隐藏，留空保留现有地址。' : undefined}><input type="url" value={String(config.url || '')} onChange={e => change('url', e.target.value)} placeholder={channel?.config.urlConfigured ? '留空保持已保存地址' : kind === 'feishu' ? 'https://open.feishu.cn/open-apis/bot/v2/hook/…' : 'https://your-server.example/alerts'} required={!channel?.config.urlConfigured} /></Field><Field label="签名密钥" hint={channel ? '留空保留已保存密钥。' : '用于验证消息来源。'}><input type="password" autoComplete="new-password" value={String(config.secret || '')} onChange={e => change('secret', e.target.value)} /></Field></>}
      <div className="modal__actions"><button type="button" className="button" disabled={busy} onClick={onClose}>取消</button><button className="button button--primary" disabled={busy || checking}>{busy ? <LoaderCircle className="spin" size={17} /> : <Check size={17} />}保存渠道</button></div>
    </form>
  </Modal>;
}

