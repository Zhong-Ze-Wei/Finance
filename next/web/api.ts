const TOKEN_KEY = 'holdings-observer-token';
export const API_BASE = `${import.meta.env?.BASE_URL ?? '/'}api/v1`;

declare global {
  interface Window {
    takeFinanceDashboard?: (path: string, workspace: string | null, token: string) => Promise<Response> | undefined;
  }
}

export function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ''; }
export function setToken(token: string) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiResponse(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const workspace = expectedWorkspace();
  if(workspace && !['/auth/login','/auth/activate','/auth/status'].includes(path))headers.set('X-Finance-Workspace',workspace);
  const startup = !options.method && (path==='/dashboard?view=workspace' || path.startsWith('/dashboard?view=workspace&initialChart='))
    ? window.takeFinanceDashboard?.(path, workspace, token)
    : undefined;
  const response = await (startup ?? fetch(`${API_BASE}${path}`, { ...options, headers, credentials: 'same-origin' }));
  if (response.status === 401) window.dispatchEvent(new Event('observer:unauthorized'));
  return response;
}

export async function readApiJson<T>(response: Response): Promise<T> {
  const text = await response.text();
  let data: unknown;
  try { data = text ? JSON.parse(text) : undefined; }
  catch { throw new Error(`服务器返回了无法读取的内容（${response.status}），请检查服务状态。`); }
  if (!response.ok) {
    const message = data && typeof data === 'object' ? (data as { error?: string | { message?: string }; message?: string; code?: string }) : {};
    const detail = typeof message.error === 'string' ? message.error : message.error?.message || message.message;
    if(message.code==='WORKSPACE_CHANGED' && typeof window!=='undefined')window.dispatchEvent(new Event(sessionChangedEvent));
    throw new ApiError(detail || `请求失败（${response.status}）`, response.status, message.code);
  }
  return data as T;
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  return readApiJson<T>(await apiResponse(path, options));
}

export const json = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });

const numberFormats = new Map<number,Intl.NumberFormat>();
const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

export function formatNumber(value: string | number | null | undefined, digits = 2) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—';
  let format=numberFormats.get(digits);
  if (!format) {
    format=new Intl.NumberFormat('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits,format);
  }
  return format.format(Number(value));
}

export function signed(value: string | number | null | undefined, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${Number(value) > 0 ? '+' : ''}${formatNumber(value, digits)}`;
}

export function formatPrice(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—';
  const number = Number(value), absolute = Math.abs(number);
  if (absolute > 0 && absolute < 0.00000001) return number.toPrecision(4);
  const digits = absolute > 0 && absolute < 1 ? Math.min(12, Math.max(3, 3 - Math.floor(Math.log10(absolute)))) : absolute < 10 ? 3 : 2;
  return formatNumber(number, digits);
}

export function dateTime(value: string | undefined | null) {
  if (!value) return '尚未记录';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return dateTimeFormat.format(date);
}

export function colorClass(value: string | number | null | undefined) {
  return value == null ? '' : Number(value) > 0 ? 'is-positive' : Number(value) < 0 ? 'is-negative' : '';
}
import { expectedWorkspace, sessionChangedEvent } from './workspace-session.ts';

