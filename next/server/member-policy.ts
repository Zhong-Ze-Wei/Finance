import type { AppSettings, Channel } from '../shared/contracts.ts';
import { isPushKind } from '../shared/channels.ts';
import { AIPING_BASE } from './ai.ts';
import { AppError } from './domain.ts';

const aiBases = new Set([AIPING_BASE,'https://api.openai.com/v1','https://api.anthropic.com/v1']);
export const memberNewsOrigins = new Set(['https://news.google.com','https://feeds.bbci.co.uk','https://www.sec.gov','https://www.sse.com.cn','https://www.szse.cn']);
const smtpHosts = new Set(['smtp.qq.com','smtp.163.com','smtp.126.com','smtp.gmail.com','smtp.office365.com','smtp.mail.me.com']);

export function checkMemberSettings(settings: AppSettings) {
  if(settings.ai.enabled && !aiBases.has(settings.ai.baseUrl.replace(/\/+$/,''))) throw new AppError('此工作区可使用 AIPing、OpenAI 或 Anthropic 的官方 AI 地址。',400,'MEMBER_PROVIDER');
  if(settings.news.feeds.some(feed=>!memberNewsOrigins.has(new URL(feed.url).origin))) throw new AppError('此工作区的新闻源支持 Google News、BBC、SEC、上交所和深交所。',400,'MEMBER_PROVIDER');
}

export function checkMemberChannel(channel: Channel) {
  if (isPushKind(channel.kind)) return; // validateChannel locks the provider and endpoint.
  const config=channel.config;
  if(channel.kind==='email'){
    if(config.preview || config.transport==='emailjs' || smtpHosts.has(String(config.host).toLowerCase()) && [465,587].includes(Number(config.port)))return;
    throw new AppError('请选择受支持的邮件主机，使用 465 或 587 端口。',400,'MEMBER_PROVIDER');
  }
  if(channel.kind==='feishu' && /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[a-z\d-]+$/i.test(String(config.url)))return;
  throw new AppError('请选择内置渠道，普通成员不能使用自定义 Webhook 或非官方地址。',400,'MEMBER_PROVIDER');
}
