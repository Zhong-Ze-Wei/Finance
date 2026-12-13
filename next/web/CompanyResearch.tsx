import { useEffect, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import type { CompanyResearch as Research, ResearchFact } from '../shared/company-research.ts';
import { api, dateTime, formatNumber } from './api.ts';
import { ErrorBox, Field, Loading, Modal } from './components.tsx';
import './company-research.css';

const metrics: Record<ResearchFact['metric'], string> = {
  revenue: '营收',
  grossProfit: '毛利润',
  netIncome: '净利润',
  operatingCash: '经营现金流',
  assets: '总资产',
  cash: '现金及现金等价物',
};

function Source({ url, children }: { url: string; children: React.ReactNode }) {
  return <a href={url} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function Financials({ facts }: { facts: ResearchFact[] }) {
  if (!facts.length) return null;
  const periods = [...new Set(facts.map(fact => fact.periodEnd))].sort().reverse();
  return <section className="company-research__section">
    <h3>财务概况</h3>
    <p>SEC 年度披露 · 按财年截止日 · 金额以亿为单位</p>
    <table className="company-research__table"><thead><tr><th scope="col">指标</th>
      {periods.map(period => <th scope="col" key={period}>{period}</th>)}
    </tr></thead><tbody>
      {Object.entries(metrics).filter(([metric]) => facts.some(fact => fact.metric === metric)).map(([metric, label]) => (
        <tr key={metric}><th scope="row">{label}</th>{periods.map(period => {
          const fact = facts.find(item => item.metric === metric && item.periodEnd === period);
          return <td key={period}>{fact ? <Source url={fact.url}>
            {formatNumber(fact.value / 100_000_000)} {fact.unit}
          </Source> : '—'}</td>;
        })}</tr>
      ))}
    </tbody></table>
  </section>;
}

function ResearchResults({ result, onSelect }: { result: Research; onSelect: (symbol: string) => void }) {
  return <div className="company-research__results">
    <div className="company-research__title">
      <h3>{result.symbol}{result.company ? ` · ${result.company.name}` : ''}</h3>
      {result.company && <p>{result.company.industry} {result.company.sic && `· SIC ${result.company.sic}`} · <Source url={result.company.url}>SEC 公司档案</Source></p>}
      <p>取得于 {dateTime(result.fetchedAt)}</p>
    </div>
    {result.issues.length > 0 && <ul className="company-research__issues">{result.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
    {!result.company && !result.industry && !result.news.length && <p>{result.issues.length ? '本次没有取得企业资料。' : '没有找到这个代码的企业资料，请核对美股代码。'}</p>}
    <Financials facts={result.financials} />
    {(result.filings.length > 0 || result.annualReport) && <section className="company-research__section">
      <h3>SEC 披露</h3>
      {result.annualReport && <p><Source url={result.annualReport.url}>最近年报 · {result.annualReport.form} · {result.annualReport.filedOn}</Source></p>}
      {result.excerpts.map(excerpt => <details key={excerpt.section}>
        <summary>{excerpt.section === 'risks' ? '风险因素' : '管理层讨论与分析'} · 章节开头</summary>
        <p lang="en">{excerpt.text}…</p>
        <Source url={excerpt.url}>打开原始年报</Source>
      </details>)}
      <ul className="company-research__links">{result.filings.map(filing => <li key={filing.url}>
        <Source url={filing.url}>{filing.form}</Source><span>{filing.filedOn}</span>
      </li>)}</ul>
    </section>}
    {result.industry && <section className="company-research__section">
      <h3>行业与同业</h3>
      <p>{result.industry.name}{result.industry.sector && ` · ${result.industry.sector}`} · <Source url={result.industry.url}>Nasdaq 分类</Source></p>
      {result.industry.peers.length > 0 && <><p>同分类公司，按来源市值排序。点击代码查看企业资料。</p>
        <ul className="company-research__peers">{result.industry.peers.map(peer => <li key={peer.symbol}>
          <button type="button" className="button" onClick={() => onSelect(peer.symbol)}>{peer.symbol}</button><span>{peer.name}</span>
        </li>)}</ul>
      </>}
    </section>}
    {result.news.length > 0 && <section className="company-research__section">
      <h3>公司与同业新闻</h3>
      <p>Nasdaq 转载 · 代码来自报道标签</p>
      <ul className="company-research__news">{result.news.map(article => <li key={article.url}>
        <Source url={article.url}>{article.title}</Source>
        <p>{[article.date, article.publisher, article.symbols.join('、')].filter(Boolean).join(' · ')}</p>
      </li>)}</ul>
    </section>}
  </div>;
}

export default function CompanyResearch({ initialSymbol, onClose }: { initialSymbol: string; onClose: () => void }) {
  const [symbol, setSymbol] = useState(initialSymbol);
  const [query, setQuery] = useState(initialSymbol ? { symbol: initialSymbol } : null);
  const [response, setResponse] = useState<{ query: { symbol: string }; data?: Research; error?: string } | null>(null);
  const current = response?.query === query ? response : null;
  const loading = query !== null && !current;

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    api<Research>(`/research/companies/${encodeURIComponent(query.symbol)}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResponse({ query, data }); })
      .catch(error => { if (!controller.signal.aborted) setResponse({ query, error: error.message }); });
    return () => controller.abort();
  }, [query]);

  function select(next: string) {
    if (loading || !next.trim()) return;
    const normalized = next.trim().toUpperCase();
    setSymbol(normalized);
    setQuery({ symbol: normalized });
  }

  function search(event: FormEvent) {
    event.preventDefault();
    select(symbol);
  }

  return <Modal title="企业研究" subtitle="查看美股公司披露、年度财务与同业动态" className="modal--company-research" wide onClose={onClose}>
    <form className="company-research__search" onSubmit={search}>
      <Field label="美股代码"><input value={symbol} onChange={event => setSymbol(event.target.value)} maxLength={15}
        placeholder="例如 NVDA、TSM" required autoComplete="off" spellCheck={false} /></Field>
      <button className="button button--primary" disabled={loading}><Search size={16} />查询</button>
    </form>
    {!query && <p className="company-research__hint">输入一家公司，查看其行业与同类上市公司。</p>}
    {loading && <div role="status"><Loading text={`正在读取 ${query.symbol} 的资料…`} /></div>}
    <ErrorBox message={current?.error ?? null} />
    {current?.data && <ResearchResults result={current.data} onSelect={select} />}
  </Modal>;
}
