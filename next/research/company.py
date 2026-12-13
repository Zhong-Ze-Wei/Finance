"""Return a bounded company research snapshot as JSON for the Finance server."""
import contextlib
import json
import math
import os
import re
import sys
from datetime import date
from urllib.parse import urlsplit

TICKER = re.compile(r"[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?")
ANNUAL_FORMS = ("10-K", "20-F", "40-F")
ANNUAL_FACT_FORMS = (*ANNUAL_FORMS, *(f"{form}/A" for form in ANNUAL_FORMS))
PERIODIC_FORMS = (*ANNUAL_FORMS, "10-Q")
EVENT_FORMS = ("8-K", "6-K", "DEF 14A")
METRICS = {
    "revenue": (
        "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax",
        "us-gaap:Revenues",
        "us-gaap:SalesRevenueNet",
        "ifrs-full:Revenue",
    ),
    "grossProfit": ("us-gaap:GrossProfit", "ifrs-full:GrossProfit"),
    "netIncome": ("us-gaap:NetIncomeLoss", "ifrs-full:ProfitLoss"),
    "operatingCash": (
        "us-gaap:NetCashProvidedByUsedInOperatingActivities",
        "ifrs-full:CashFlowsFromUsedInOperatingActivities",
    ),
    "assets": ("us-gaap:Assets", "ifrs-full:Assets"),
    "cash": (
        "us-gaap:CashAndCashEquivalentsAtCarryingValue",
        "ifrs-full:CashAndCashEquivalents",
    ),
}
NASDAQ_SCREENER = "https://www.nasdaq.com/market-activity/stocks/screener"


def filing_entry(filing):
    return {
        "form": filing.form,
        "filedOn": str(filing.filing_date),
        "url": filing.url,
    }


def annual_facts(company, reports):
    facts = company.get_facts()
    if not facts:
        return []
    periods = {date.fromisoformat(f.report_date): f for f in reports}
    if not periods:
        return []
    result = []
    for key, concepts in METRICS.items():
        candidates = []
        for rank, concept in enumerate(concepts):
            for fact in facts.query().by_concept(concept, exact=True).execute():
                if (
                    fact.period_end not in periods
                    or fact.form_type not in ANNUAL_FACT_FORMS
                    or fact.is_dimensioned
                    or not re.fullmatch(r"[A-Z]{3}", fact.unit or "")
                    or not re.fullmatch(r"\d{10}-\d{2}-\d{6}", fact.accession or "")
                    or fact.numeric_value is None
                    or not math.isfinite(fact.numeric_value)
                ):
                    continue
                if key in ("assets", "cash"):
                    if fact.period_start is not None:
                        continue
                elif not fact.period_start or not 330 <= (fact.period_end - fact.period_start).days <= 385:
                    continue
                candidates.append((rank, fact))
        for period, report in periods.items():
            matches = [(rank, f) for rank, f in candidates if f.period_end == period]
            if not matches:
                continue
            _, fact = min(matches, key=lambda row: (
                row[1].accession != report.accession_no,
                row[0],
                -(row[1].filing_date or date.min).toordinal(),
            ))
            accession = fact.accession
            result.append({
                "metric": key,
                "value": fact.numeric_value,
                "unit": fact.unit,
                "periodStart": str(fact.period_start) if fact.period_start else None,
                "periodEnd": str(fact.period_end),
                "url": (
                    f"https://www.sec.gov/Archives/edgar/data/{company.cik}/"
                    f"{accession.replace('-', '')}/{accession}-index.html"
                ),
            })
    return result


def log_failure(section, error):
    print(f"{section}: {type(error).__name__}", file=sys.stderr)


def company_data(symbol, identity, result):
    from edgar import Company, set_identity
    from edgar.exceptions import CompanyNotFoundError

    set_identity(identity)
    try:
        company = Company(symbol)
        # The ticker lookup also accepts unlisted issuers. Require current ticker membership.
        if symbol.replace(".", "-") not in {t.upper().replace(".", "-") for t in company.tickers}:
            return
    except CompanyNotFoundError:
        return

    result["company"] = {
        "name": company.name,
        "cik": str(company.cik),
        "sic": str(company.sic) if company.sic else None,
        "industry": company.industry,
        "url": f"https://www.sec.gov/edgar/browse/?CIK={company.cik}&owner=exclude",
    }
    recent = []
    for forms, count in ((PERIODIC_FORMS, 3), (EVENT_FORMS, 5)):
        filings = company.get_filings(form=list(forms))
        if len(filings):
            recent.extend(filings.latest(count))
    recent.sort(key=lambda filing: filing.filing_date, reverse=True)
    result["filings"] = [filing_entry(filing) for filing in recent]
    annual = {}
    reports = company.get_filings(form=list(ANNUAL_FORMS), amendments=False)
    for filing in reports.latest(5) if len(reports) else []:
        if filing.report_date and filing.report_date not in annual and date.fromisoformat(filing.report_date) <= date.today():
            annual[filing.report_date] = filing
        if len(annual) == 2:
            break
    try:
        result["financials"] = annual_facts(company, list(annual.values()))
        if annual and next(iter(annual)) not in {fact["periodEnd"] for fact in result["financials"]}:
            result["issues"].append("SEC 结构化数据缺少最近财年的可比指标，请查看最近年报。")
    except Exception as error:
        log_failure("EdgarTools financials", error)
        result["issues"].append("SEC 财务数据暂时无法读取。")
    latest = next(iter(annual.values()), None)
    if latest:
        result["annualReport"] = filing_entry(latest)
    if latest and latest.form == "10-K":
        try:
            report = latest.obj()
            for key, attr in (("risks", "risk_factors"), ("discussion", "management_discussion")):
                text = " ".join((getattr(report, attr, None) or "").split())
                if text:
                    result["excerpts"].append({"section": key, "text": text[:950], "url": latest.url})
        except Exception as error:
            log_failure("EdgarTools annual report", error)
            result["issues"].append("SEC 年报章节暂时无法提取，请打开原文。")


def nasdaq_data(symbol, result):
    from openbb import obb

    def nasdaq_symbol(value):
        return re.sub(r"[/-]", ".", value)

    symbols = [symbol]
    try:
        rows = obb.nasdaq.equity.screener(provider="nasdaq").results
        subject = next((row for row in rows if row.symbol == symbol), None)
        if not subject and re.search(r"[.-]", symbol):
            subject = next((row for row in rows if nasdaq_symbol(row.symbol) == nasdaq_symbol(symbol)), None)
        if subject and subject.industry:
            if TICKER.fullmatch(subject.symbol):
                symbols = [subject.symbol]
            peers = [
                row for row in rows
                if row.symbol != subject.symbol
                and row.industry == subject.industry
                and row.sector == subject.sector
                and TICKER.fullmatch(row.symbol)
                and row.market_cap and math.isfinite(row.market_cap) and row.market_cap > 0
                and not re.search(r"\b(?:warrants?|rights?|units?|preferred)\b", row.name or "", re.I)
            ]
            peers.sort(key=lambda row: row.market_cap, reverse=True)
            result["industry"] = {
                "name": subject.industry,
                "sector": subject.sector,
                "url": NASDAQ_SCREENER,
                "peers": [{"symbol": row.symbol, "name": row.name} for row in peers[:6]],
            }
            symbols.extend(row.symbol for row in peers[:2])
    except Exception as error:
        log_failure("OpenBB Nasdaq screener", error)
        result["issues"].append("Nasdaq 行业筛选暂不可用。")

    try:
        news = obb.news.company(symbol=",".join(symbols), limit=18, provider="nasdaq").results
        seen = set()
        for article in news:
            url = str(article.url)
            parsed = urlsplit(url)
            if parsed.scheme != "https" or parsed.hostname not in ("www.nasdaq.com", "nasdaq.com") or url in seen:
                continue
            title = " ".join((article.title or "").split())[:350]
            if not title:
                continue
            tagged = {tag.strip().upper() for tag in (article.symbols or "").split(",")}
            related = [ticker for ticker in symbols if ticker in tagged]
            if not related:
                continue
            seen.add(url)
            result["news"].append({
                "title": title,
                "date": str(article.date)[:10] if article.date else None,
                "publisher": (article.publisher or "Nasdaq")[:100],
                "symbols": related,
                "url": url,
            })
            if len(result["news"]) == 8:
                break
    except Exception as error:
        log_failure("OpenBB Nasdaq news", error)
        result["issues"].append("Nasdaq 新闻暂不可用。")


def research(provider, symbol):
    if provider == "edgar":
        result = {"company": None, "filings": [], "financials": [], "annualReport": None, "excerpts": [], "issues": []}
        identity = os.environ.get("FINANCE_SEC_IDENTITY", "").strip()
        if not identity:
            result["issues"].append("填写服务端 FINANCE_SEC_IDENTITY 联系信息后可查询 SEC 披露。")
            return result
        try:
            company_data(symbol, identity, result)
        except Exception as error:
            log_failure("EdgarTools", error)
            result["issues"].append("SEC 公司资料暂不可用。")
        return result

    result = {"industry": None, "news": [], "issues": []}
    try:
        nasdaq_data(symbol, result)
    except Exception as error:
        log_failure("OpenBB", error)
        result["issues"].append("OpenBB 数据暂不可用。")
    return result


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in ("edgar", "openbb") or not TICKER.fullmatch(sys.argv[2]):
        sys.exit("Invalid provider or ticker")
    with contextlib.redirect_stdout(sys.stderr):
        snapshot = research(sys.argv[1], sys.argv[2])
    print(json.dumps(snapshot, allow_nan=False))
