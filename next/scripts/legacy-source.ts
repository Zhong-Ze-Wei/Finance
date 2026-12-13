import { execFileSync } from 'node:child_process';

export interface LegacySnapshot {
  cards: Array<Record<string, unknown>>;
  gateway: { baseUrl: string; apiKey: string; model: string } | null;
  recipientCount: number;
  proxy?: string;
}

export interface LegacyEmail {
  transport: 'emailjs'; preview: false; serviceId: string; templateId: string;
  publicKey: string; privateKey: string; to: string;
}

/** Explicit, read-only mail migration; never emits credentials or addresses. */
export function readLocalLegacyEmail(container = 'crypto-dashboard-backend'): LegacyEmail | null {
  if (!/^[a-zA-Z0-9_.-]+$/.test(container)) throw new Error('旧版容器名称无效');
  const script = String.raw`
import mysql from '/app/server/node_modules/mysql2/promise.js';
const e=process.env;
if(!e.LOCAL_AUTO_LOGIN) throw Error('Legacy local account is not configured');
const connection=await mysql.createConnection({host:e.DB_HOST||'localhost',port:Number(e.DB_PORT||3306),user:e.DB_USER,password:e.DB_PASSWORD,database:e.DB_NAME||'crypto_dashboard'});
try {
  await connection.query('SET TRANSACTION READ ONLY'); await connection.beginTransaction();
  const [users]=await connection.query('SELECT id FROM users WHERE username=? AND is_active=1',[e.LOCAL_AUTO_LOGIN]);
  if(users.length!==1) throw Error('Legacy local account is ambiguous');
  const [rows]=await connection.query('SELECT email FROM user_emails WHERE user_id=? ORDER BY is_primary DESC,id',[users[0].id]);
  const serviceId=e.EMAILJS_SERVICE_ID||e.VITE_EMAILJS_SERVICE_ID,templateId=e.EMAILJS_TEMPLATE_ID||e.VITE_EMAILJS_TEMPLATE_ID,publicKey=e.EMAILJS_PUBLIC_KEY||e.VITE_EMAILJS_PUBLIC_KEY;
  const to=[...new Set(rows.map(row=>String(row.email).trim()))].join(',');
  await connection.rollback();
  process.stdout.write(JSON.stringify(serviceId&&templateId&&publicKey&&to ? {transport:'emailjs',preview:false,serviceId,templateId,publicKey,privateKey:e.EMAILJS_PRIVATE_KEY||'',to} : null));
} finally {await connection.end();}
`;
  try {
    return JSON.parse(execFileSync('docker',['exec','-i',container,'node','--input-type=module'],{input:script,encoding:'utf8',maxBuffer:100_000,timeout:30_000,stdio:['pipe','pipe','pipe']})) as LegacyEmail | null;
  } catch { throw new Error('无法只读加载旧版邮件配置；旧库未修改，凭据未输出'); }
}

/** Read only the account explicitly configured by the user's existing local app.
 * The old service owns its MySQL credentials. Nothing is printed or written there.
 * This optional migration utility adds no MySQL dependency to the new service.
 */
export function readLocalLegacy(container = 'crypto-dashboard-backend'): LegacySnapshot {
  if (!/^[a-zA-Z0-9_.-]+$/.test(container)) throw new Error('旧版容器名称无效');
  const script = String.raw`
import mysql from '/app/server/node_modules/mysql2/promise.js';
const e = process.env;
if (!e.LOCAL_AUTO_LOGIN) throw Error('Legacy local account is not configured');
const connection = await mysql.createConnection({host:e.DB_HOST || 'localhost',port:Number(e.DB_PORT || 3306),user:e.DB_USER,password:e.DB_PASSWORD,database:e.DB_NAME || 'crypto_dashboard'});
try {
  await connection.query('SET TRANSACTION READ ONLY');
  await connection.beginTransaction();
  const [users] = await connection.query('SELECT id FROM users WHERE username=? AND is_active=1',[e.LOCAL_AUTO_LOGIN]);
  if(users.length !== 1) throw Error('Legacy local account is ambiguous');
  const [rows] = await connection.query('SELECT * FROM user_asset_cards WHERE user_id=? ORDER BY sort_order,id',[users[0].id]);
  const [recipients] = await connection.query('SELECT COUNT(*) AS count FROM user_emails WHERE user_id=?',[users[0].id]);
  const parse = v => typeof v === 'string' ? JSON.parse(v) : v;
  const cards = rows.map(r=>({id:r.card_id,name:r.name,symbol:r.symbol,priceSource:r.price_source,priceId:r.price_id,ohlcSource:r.ohlc_source,ohlcId:r.ohlc_id,newsKeywords:parse(r.news_keywords),type:r.type,category:r.category,position:parse(r.position),alert:parse(r.alert),visible:!!r.visible,order:r.sort_order,isDefault:!!r.is_default}));
  const gateway = e.MAGPIE_BASE_URL && e.MAGPIE_API_KEY ? {baseUrl:e.MAGPIE_BASE_URL,apiKey:e.MAGPIE_API_KEY,model:'auto/deepseek-v4.1-flash'} : null;
  await connection.rollback();
  process.stdout.write(JSON.stringify({cards,gateway,proxy:e.VPN_PROXY?.split(',')[0]?.trim(),recipientCount:Number(recipients[0].count)}));
} finally { await connection.end(); }
`;
  try {
    const raw = execFileSync('docker', ['exec', '-i', container, 'node', '--input-type=module'], { input: script, encoding: 'utf8', maxBuffer: 3_000_000, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] });
    const snapshot = JSON.parse(raw) as LegacySnapshot;
    if (!Array.isArray(snapshot.cards) || snapshot.cards.length > 500) throw new Error();
    if (snapshot.gateway) {
      const url = new URL(snapshot.gateway.baseUrl);
      // The new local process runs on the host, outside the legacy container.
      if (url.hostname === 'host.docker.internal') url.hostname = '127.0.0.1';
      snapshot.gateway.baseUrl = url.toString().replace(/\/$/, '');
    }
    if (snapshot.proxy) {
      const url = new URL(snapshot.proxy);
      if (url.hostname === 'host.docker.internal') url.hostname = '127.0.0.1';
      if (!['http:','https:'].includes(url.protocol)) delete snapshot.proxy;
      else snapshot.proxy = url.toString().replace(/\/$/, '');
    }
    return snapshot;
  } catch {
    // Child errors can include connection details; never echo stdout/stderr.
    throw new Error('无法只读加载旧版本机账户，请确认旧版容器、数据库和 LOCAL_AUTO_LOGIN 配置；旧库未修改');
  }
}
