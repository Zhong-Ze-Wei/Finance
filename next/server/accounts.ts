import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { themes, type AccountInvitation, type AccountViewer, type AlertIntegration, type IssuedAlertIntegration, type ManagedAccount, type ThemeId } from '../shared/accounts.ts';
import { AppError } from './domain.ts';
import { hashPassword, passwordVerifier } from './password.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const credential = () => randomBytes(32).toString('base64url');
const isCredential = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value);
export const memberSessionMs = 30 * 86_400_000;
const invitationMs = 24 * 3_600_000;
const maskPassword = 'scrypt:' + '0'.repeat(32) + ':' + '0'.repeat(128);
const inviteError = () => new AppError('邀请已失效。请向管理员索取新邀请。', 400, 'INVITATION_EXPIRED');
export const alertCredentialPrefix = 'fin_alert_';

type AccountRow = {
  id: string;
  login: string;
  status: ManagedAccount['status'];
  created_at: number;
  password_hash: string | null;
  invitation_expires?: number;
  theme: ThemeId | null;
  version: number;
};

type IntegrationRow = {id:string;name:string;created_at:number;updated_at:number;version:number};

function publicIntegration(row: IntegrationRow):AlertIntegration {
  return {id:row.id,name:row.name,createdAt:new Date(row.created_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString(),version:row.version};
}

function publicAccount(row: AccountRow): ManagedAccount {
  return {id:row.id,login:row.login,status:row.status,version:row.version,createdAt:new Date(row.created_at).toISOString(),
    ...(row.invitation_expires !== undefined && {inviteExpiresAt:new Date(row.invitation_expires).toISOString()})};
}

function normalizeLogin(value: unknown) {
  return typeof value === 'string' && value.length <= 64 ? value.trim().toLowerCase() : '';
}

export class AccountRegistry {
  readonly db: DatabaseSync;
  readonly now: () => Date;

  constructor(filename: string, now = () => new Date()) {
    this.now = now;
    this.db = new DatabaseSync(filename);
    if (filename !== ':memory:') chmodSync(filename, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, password_hash TEXT,
        status TEXT NOT NULL CHECK (status IN ('invited','active','disabled')), created_at INTEGER NOT NULL,
        theme TEXT CHECK (theme IN ('midnight','paper','forest')), version INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE TABLE IF NOT EXISTS invitations (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
      CREATE TABLE IF NOT EXISTS owner_preferences (
        singleton INTEGER PRIMARY KEY CHECK (singleton=1), theme TEXT NOT NULL CHECK (theme IN ('midnight','paper','forest'))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS alert_integrations (
        id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      ) STRICT;
      CREATE INDEX IF NOT EXISTS alert_integrations_workspace ON alert_integrations(user_id,created_at);`);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result=work(); this.db.exec('COMMIT'); return result; }
    catch (error) { if(this.db.isTransaction) this.db.exec('ROLLBACK'); throw error; }
  }

  private row(id: string) {
    return this.db.prepare('SELECT * FROM users WHERE id=?').get(id) as AccountRow | undefined;
  }

  list() {
    const records=this.db.prepare(`SELECT users.*, COALESCE(invitations.expires_at,-1) AS invitation_expires
      FROM users LEFT JOIN invitations ON invitations.user_id=users.id ORDER BY users.created_at,users.id`).all();
    return records.map(value=>{
      const {invitation_expires,...row}=value as AccountRow;
      return publicAccount(invitation_expires===-1 ? row : {...row,invitation_expires});
    });
  }

  private invitation(row: AccountRow): AccountInvitation {
    const code=credential(), expires=this.now().getTime()+invitationMs;
    this.db.prepare('INSERT OR REPLACE INTO invitations(user_id,token_hash,expires_at) VALUES(?,?,?)').run(row.id,digest(code),expires);
    return {member:publicAccount({...row,invitation_expires:expires}),code,expiresAt:new Date(expires).toISOString()};
  }

  invite(input: unknown) {
    const login=normalizeLogin(input);
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(login) || login==='owner') throw new AppError('用户名需为 3–32 位字母、数字、点、下划线或连字符。');
    return this.transaction(()=>{
      if (this.db.prepare('SELECT id FROM users WHERE login=?').get(login)) throw new AppError('该用户名已存在。',409,'LOGIN_EXISTS');
      const id=randomUUID();
      this.db.prepare("INSERT INTO users(id,login,status,created_at) VALUES(?,?,'invited',?)").run(id,login,this.now().getTime());
      return this.invitation(this.row(id)!);
    });
  }

  renewInvitation(id: string) {
    return this.transaction(()=>{
      const row=this.row(id);
      if (!row || row.status!=='invited') throw new AppError('该账户没有待接受的邀请。',404);
      return this.invitation(row);
    });
  }

  private createSession(userId: string) {
    const token=credential(), expires=this.now().getTime()+memberSessionMs;
    this.db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(digest(token),userId,expires);
    return token;
  }

  async activate(code: unknown, input: unknown) {
    if (!isCredential(code)) throw inviteError();
    if (typeof input!=='string' || input.length<12 || Buffer.byteLength(input)>1024) throw new AppError('请输入至少 12 位密码。');
    const hash=digest(code);
    const find=()=>this.db.prepare(`SELECT users.* FROM users JOIN invitations ON invitations.user_id=users.id
      WHERE invitations.token_hash=? AND invitations.expires_at>? AND users.status='invited'`).get(hash,this.now().getTime()) as AccountRow | undefined;
    if (!find()) throw inviteError();
    const passwordHash=await hashPassword(input);
    return this.transaction(()=>{
      const row=find();
      if (!row) throw inviteError();
      this.db.prepare("UPDATE users SET password_hash=?,status='active',version=version+1 WHERE id=?").run(passwordHash,row.id);
      this.db.prepare('DELETE FROM invitations WHERE user_id=?').run(row.id);
      return this.createSession(row.id);
    });
  }

  async login(user: unknown, input: unknown) {
    const login=normalizeLogin(user);
    const find=()=>this.db.prepare("SELECT * FROM users WHERE login=? AND status='active'").get(login) as AccountRow | undefined;
    const row=find();
    const valid=typeof input==='string' && await passwordVerifier(row?.password_hash ?? maskPassword)(input);
    return this.transaction(()=>{
      const current=find();
      if (!valid || !row?.password_hash || current?.password_hash!==row.password_hash || current.version!==row.version) {
        throw new AppError('用户名或密码不正确。',401,'UNAUTHORIZED');
      }
      return this.createSession(row.id);
    });
  }

  viewer(value: unknown): AccountViewer | undefined {
    if (!isCredential(value)) return;
    const row=this.db.prepare(`SELECT users.* FROM users JOIN sessions ON sessions.user_id=users.id
      WHERE sessions.token_hash=? AND sessions.expires_at>? AND users.status='active'`).get(digest(value),this.now().getTime()) as AccountRow | undefined;
    if (row) return {id:row.id,login:row.login,role:'member',theme:row.theme};
  }

  ownerViewer(): AccountViewer {
    const value=this.db.prepare('SELECT theme FROM owner_preferences WHERE singleton=1').get();
    return {id:'owner',login:null,role:'owner',theme:(value?.theme ?? null) as AccountViewer['theme']};
  }

  preference(viewer: AccountViewer, value: unknown): AccountViewer {
    if (!themes.includes(value as ThemeId)) throw new AppError('请选择可用的主题。');
    const theme=value as ThemeId;
    if(viewer.role==='owner') this.db.prepare('INSERT INTO owner_preferences(singleton,theme) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET theme=excluded.theme').run(theme);
    else this.db.prepare('UPDATE users SET theme=? WHERE id=?').run(theme,viewer.id);
    return {...viewer,theme};
  }

  integrations(viewer: AccountViewer) {
    const rows=this.db.prepare('SELECT id,name,created_at,updated_at,version FROM alert_integrations WHERE user_id IS ? ORDER BY created_at,id')
      .all(viewer.role==='owner'?null:viewer.id);
    return rows.map(row=>publicIntegration(row as IntegrationRow));
  }

  issueIntegration(viewer: AccountViewer, value: unknown):IssuedAlertIntegration {
    const name=typeof value==='string'?value.trim():'';
    if(!name || name.length>60 || /[\x00-\x1f\x7f]/.test(name))throw new AppError('请输入 1–60 位令牌名称。');
    const id=randomUUID(), timestamp=this.now().getTime(), token=alertCredentialPrefix+credential();
    this.db.prepare('INSERT INTO alert_integrations(id,user_id,name,token_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(id,viewer.role==='owner'?null:viewer.id,name,digest(token),timestamp,timestamp);
    return {integration:publicIntegration({id,name,created_at:timestamp,updated_at:timestamp,version:1}),token};
  }

  changeIntegration(viewer: AccountViewer, id: string, version: unknown, rotate: boolean):IssuedAlertIntegration|null {
    const userId=viewer.role==='owner'?null:viewer.id;
    return this.transaction(()=>{
      const row=this.db.prepare('SELECT id,name,created_at,updated_at,version FROM alert_integrations WHERE id=? AND user_id IS ?')
        .get(id,userId) as IntegrationRow|undefined;
      if(!row)throw new AppError('令牌不存在。',404,'INTEGRATION_NOT_FOUND');
      if(row.version!==version)throw new AppError('令牌已有更新，请刷新后继续。',409,'VERSION_CONFLICT');
      if(!rotate){this.db.prepare('DELETE FROM alert_integrations WHERE id=?').run(id);return null;}
      const token=alertCredentialPrefix+credential(), updatedAt=this.now().getTime();
      this.db.prepare('UPDATE alert_integrations SET token_hash=?,updated_at=?,version=version+1 WHERE id=?').run(digest(token),updatedAt,id);
      return {integration:publicIntegration({...row,updated_at:updatedAt,version:row.version+1}),token};
    });
  }

  resolveIntegration(token:string) {
    if(!token.startsWith(alertCredentialPrefix) || !isCredential(token.slice(alertCredentialPrefix.length)))return;
    const row=this.db.prepare(`SELECT i.id,i.user_id FROM alert_integrations i LEFT JOIN users u ON i.user_id=u.id
      WHERE i.token_hash=? AND (i.user_id IS NULL OR u.status='active')`).get(digest(token));
    if(row)return {id:String(row.id),workspaceId:row.user_id===null?'owner':String(row.user_id)};
  }

  revokeSession(value: unknown) {
    if (isCredential(value)) this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(value));
  }

  revokeAll(id: string) {
    return this.transaction(()=>{
      if (!this.row(id)) throw new AppError('账户不存在。',404);
      this.db.prepare('UPDATE users SET version=version+1 WHERE id=?').run(id);
      return {revoked:this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id).changes};
    });
  }

  setStatus(id: string, version: unknown, status: unknown) {
    if (status!=='active' && status!=='disabled') throw new AppError('账户状态无效。');
    return this.transaction(()=>{
      const row=this.row(id);
      if (!row || row.status==='invited') throw new AppError('账户尚未激活或不存在。',404);
      if (row.version!==version) throw new AppError('账户已有更新，请刷新后继续。',409,'VERSION_CONFLICT');
      if (row.status===status) return publicAccount(row);
      this.db.prepare('UPDATE users SET status=?,version=version+1 WHERE id=?').run(status,id);
      if(status==='disabled') this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      return publicAccount(this.row(id)!);
    });
  }

  cleanSessions() { this.db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(this.now().getTime()); }
  active(id: string) { return this.row(id)?.status==='active'; }
  activeIds() { return this.db.prepare("SELECT id FROM users WHERE status='active' ORDER BY created_at,id").all().map(row=>String(row.id)); }
  close() { this.db.close(); }
}
