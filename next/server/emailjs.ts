import type { Delivery, EmailConnectionCheck } from '../shared/contracts.ts';

/** The official history API can confirm credentials, without invoking /send. */
export async function checkEmailJs(config: Record<string, unknown>, fetchImpl: typeof fetch): Promise<Omit<EmailConnectionCheck,'checkedAt'>> {
  if (!config.privateKey) return { status:'private_key_missing' };
  const url = new URL('https://api.emailjs.com/api/v1.1/history');
  url.search = new URLSearchParams({user_id:String(config.publicKey),accessToken:String(config.privateKey),page:'1',count:'20'}).toString();
  try {
    const response = await fetchImpl(url, {redirect:'error',signal:AbortSignal.timeout(8000)});
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) return {status:'limited'};
      if ([401,403].includes(response.status) && response.headers.get('cf-mitigated') !== 'challenge') return {status:'rejected'};
      return {status:'unavailable'};
    }
    const data = await response.json() as {rows?: Array<Record<string,unknown>>};
    if (!Array.isArray(data?.rows)) return {status:'unavailable'};
    return {status:'verified',matchingSuccessfulSend:data.rows.some(row=>row?.result === 1 &&
      (row.service_id === config.serviceId || row.original_service_id === config.serviceId) && row.template_id === config.templateId)};
  } catch { return {status:'unavailable'}; }
}

function rejectedRequestMessage(status: number, receipt: string, headers: Headers, privateKeyConfigured: boolean): string {
  if (headers.get('cf-mitigated') === 'challenge') {
    return `EmailJS 请求被上游安全验证拦截（HTTP ${status}）。本次未获得发信回执，请检查供应商或改用 SMTP。`;
  }
  if (/disabled for non.browser/i.test(receipt)) {
    return 'EmailJS 未允许服务器调用。请在 EmailJS → Account → Security 启用非浏览器 API 请求，或改用 SMTP。';
  }
  if (status === 403) {
    if (/recaptcha|captcha/i.test(receipt)) {
      return 'EmailJS 模板要求人机验证，后台无法完成。请为后台提醒使用独立的邮件渠道，例如 SMTP。';
    }
    if (/access.?token|private.?key/i.test(receipt)) {
      return 'EmailJS 拒绝了 Private Key。请核对账户的私钥授权设置，并在通知渠道中保存同一账户的 Private Key。';
    }
    if (/origin|domain.*allow|allowlist|whitelist/i.test(receipt)) {
      return 'EmailJS 拒绝了请求来源。请在 EmailJS → Account → Security 核对来源限制和服务器 API 权限。';
    }
    return privateKeyConfigured
      ? 'EmailJS 返回 HTTP 403，回执未说明具体原因。请核对服务器 API 权限，以及服务、模板和密钥是否属于同一账户。'
      : 'EmailJS 返回 HTTP 403，且本渠道未配置 Private Key。请先核对非浏览器 API 权限；如果账户要求私钥授权，再填写 Private Key。';
  }
  return `EmailJS 返回 HTTP ${status}，请核对服务、模板和账户设置`;
}

// Reuses the legacy template variables; credentials stay on the server.
// Protocol: https://www.emailjs.com/docs/rest-api/send/
export async function sendEmailJs(config: Record<string, unknown>, title: string, plain: string, fetchImpl: typeof fetch): Promise<Partial<Delivery>> {
  const html = plain.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!)).replace(/\n/g, '<br>');
  const response = await fetchImpl('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({service_id:config.serviceId,template_id:config.templateId,user_id:config.publicKey,
      ...(config.privateKey ? {accessToken:config.privateKey} : {}),
      template_params:{to_email:config.to,subject:`[持仓观察] ${title.replace(/[\r\n]/g,' ')}`,message:html}}),
  });
  const receipt = (await response.text()).trim();
  if (!response.ok) {
    const message = rejectedRequestMessage(response.status, receipt, response.headers, Boolean(config.privateKey));
    throw Object.assign(new Error(message), {permanent:response.status >= 400 && response.status < 500 && response.status !== 429});
  }
  // A proxy error page or empty body is not evidence of email acceptance.
  if (response.status !== 200 || !['OK','"OK"'].includes(receipt)) return {status:'unknown',lastError:'EmailJS 回执不明确，请核对邮件后决定是否重试'};
  return {status:'accepted'};
}
