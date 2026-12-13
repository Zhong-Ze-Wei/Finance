import type { Channel, Delivery } from '../shared/contracts.ts';

export function canOpenEmailJsSecurity(channel: Channel | undefined, delivery: Pick<Delivery, 'status' | 'lastError'> | undefined) {
  return channel?.kind === 'email' && channel.config.transport === 'emailjs' && !channel.config.preview
    && delivery?.status === 'failed' && /^EmailJS (?:返回 HTTP 403\b|未允许服务器调用|拒绝了)/.test(delivery.lastError ?? '');
}

export function EmailJsSecurityLink({ className }: { className?: string }) {
  return <a className={className} href="https://dashboard.emailjs.com/admin/account/security" target="_blank" rel="noopener noreferrer">EmailJS 安全设置</a>;
}
