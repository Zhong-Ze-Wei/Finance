import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { CompanyResearch } from '../shared/company-research.ts';
import { AppError } from './domain.ts';

const run = promisify(execFile);
const defaultPython = fileURLToPath(new URL('../.research-venv/bin/python', import.meta.url));
const script = fileURLToPath(new URL('../research/company.py', import.meta.url));
const ticker = /^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/;

export function companyResearchSymbol(value: string) {
  const symbol = value.trim().toUpperCase();
  if (!ticker.test(symbol)) throw new AppError('请输入美股代码，例如 NVDA、TSM 或 BRK.B。', 400, 'RESEARCH_SYMBOL');
  return symbol;
}

export function createCompanyResearch(dataDir: string, now: () => Date) {
  const cache = new Map<string, CompanyResearch>();
  let active: { symbol: string; task: Promise<CompanyResearch> } | undefined;
  const home = resolve(dataDir, 'research-cache');

  async function load(symbol: string): Promise<CompanyResearch> {
    const python = process.env.FINANCE_RESEARCH_PYTHON?.trim() || defaultPython;
    if (!existsSync(python)) throw new AppError('尚未安装企业研究数据源。请按部署说明安装 EdgarTools 和 OpenBB。', 503, 'RESEARCH_UNAVAILABLE');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      XDG_CACHE_HOME: join(home, 'cache'),
      PYTHONUTF8: '1',
      FINANCE_SEC_IDENTITY: process.env.FINANCE_SEC_IDENTITY,
    };
    for (const key of ['PATH', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
    async function fetchSource<T>(provider: 'edgar' | 'openbb', fallback: T) {
      try {
        const { stdout, stderr } = await run(python, [script, provider, symbol], { env, timeout: 25_000, maxBuffer: 256_000 });
        if (stderr.trim()) console.info('[company research]', provider, stderr.trim().slice(-350));
        return JSON.parse(stdout) as T;
      } catch (error) {
        console.error('[company research]', provider, symbol, (error as NodeJS.ErrnoException).code ?? (error as Error).name);
        return fallback;
      }
    }
    const edgar = await fetchSource<Pick<CompanyResearch, 'company' | 'financials' | 'annualReport' | 'filings' | 'excerpts' | 'issues'>>('edgar', {
      company: null, financials: [], annualReport: null, filings: [], excerpts: [], issues: ['EdgarTools 请求失败或超时。'],
    });
    const openbb = await fetchSource<Pick<CompanyResearch, 'industry' | 'news' | 'issues'>>('openbb', {
      industry: null, news: [], issues: ['OpenBB 请求失败或超时。'],
    });
    return { ...edgar, ...openbb, symbol, issues: [...edgar.issues, ...openbb.issues], fetchedAt: now().toISOString() };
  }

  return async function research(raw: string) {
    const symbol = companyResearchSymbol(raw);
    const cached = cache.get(symbol);
    const maxAge = cached?.issues.length ? 120_000 : 1_800_000;
    if (cached && now().getTime() - Date.parse(cached.fetchedAt) < maxAge) return cached;
    if (active?.symbol === symbol) return active.task;
    if (active) throw new AppError('正在查询另一家公司，请稍后再试。', 429, 'RESEARCH_BUSY');
    const task = load(symbol).then(result => {
      cache.delete(symbol);
      cache.set(symbol, result);
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      return result;
    }).finally(() => { active = undefined; });
    active = { symbol, task };
    return task;
  };
}
