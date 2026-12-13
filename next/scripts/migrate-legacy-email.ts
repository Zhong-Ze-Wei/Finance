import { readLocalLegacyEmail } from './legacy-source.ts';
import { validateChannel } from '../server/notifications.ts';
import type { Channel } from '../shared/contracts.ts';
import { liveAppUrl } from './live-url.ts';

const apply=process.argv.includes('--apply');
const config=readLocalLegacyEmail();
if(!config) throw new Error('旧版邮件服务或收件人未配置，未创建通知渠道');
const input={name:'我的邮件（旧版 EmailJS）',kind:'email',enabled:true,config};
validateChannel(input);
const recipientCount=config.to.split(',').length;
if(!apply) console.log(JSON.stringify({ready:true,applied:false,transport:config.transport,recipientCount,sends:0}));
else {
  const origin=process.env.OBSERVER_URL,token=process.env.API_TOKEN;
  if(!origin||!token) throw new Error('请在私有环境提供 OBSERVER_URL 和 API_TOKEN');
  const url=liveAppUrl(origin,'api/v1/channels');
  if(url.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('远端迁移必须使用 HTTPS');
  const headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
  const response=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok) throw new Error(`读取通知渠道失败：HTTP ${response.status}`);
  const existing=(await response.json() as {channels:Channel[]}).channels.find(c=>c.kind==='email'&&c.config.transport==='emailjs'&&c.config.serviceId===config.serviceId&&c.config.templateId===config.templateId&&c.config.to===config.to);
  let channel=existing;
  if(!channel){
    const saved=await fetch(url,{method:'POST',headers,body:JSON.stringify(input),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!saved.ok) throw new Error(`创建邮件渠道失败：HTTP ${saved.status}`);
    channel=await saved.json() as Channel;
  }
  console.log(JSON.stringify({applied:true,created:!existing,channelId:channel.id,transport:config.transport,recipientCount,sends:0}));
}
