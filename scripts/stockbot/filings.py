"""Official filings and financial-report providers (CNINFO, HKEX, SEC EDGAR)."""
from __future__ import annotations

import json
import re
from datetime import timedelta
from typing import Any

from .models import is_financial_report_title, make_item, report_label
from .utils import (
    BOT_UA, TZ, canonical_url, clean_text, fmt_date, fmt_datetime, now_bj,
    parse_time_bj, response_text, safe_float, truncate,
)

CNINFO_BASE = "https://www.cninfo.com.cn"
CNINFO_STATIC = "https://static.cninfo.com.cn"
CNINFO_REPORT_CATEGORIES = ";".join(
    [
        "category_ndbg_szsh",
        "category_bndbg_szsh",
        "category_yjdbg_szsh",
        "category_sjdbg_szsh",
        "category_yjygjxz_szsh",
        "category_yjkb_szsh",
    ]
)


CNINFO_RISK_KEYWORDS = ("减持", "减值", "质押", "风险", "终止", "处罚", "诉讼", "辞职", "问询", "立案")
_RISK_TITLE_RE = re.compile(
    r"减持|减值|亏损|预亏|预减|质押|风险|终止|处罚|罚款|立案|调查|诉讼|仲裁|辞职|离任|辞任|"
    r"监管函|监管措施|监管关注|监管处罚|监管工作函|问询|警示|冻结|违约|逾期|退市|解禁|担保|"
    r"稀释|摊薄|会计差错|召回|停产|事故|重整|破产"
)


def _is_risk_announcement_title(title: str) -> bool:
    """Keep real risk-related disclosures, drop “不减持 / 解除质押” style positives."""
    text = clean_text(title)
    text = re.sub(r"(?:不|未|终止|放弃|提前终止)减持", "", text)
    text = re.sub(r"解除.{0,8}?质押|质押.{0,8}?解除", "", text)
    if re.search(r"不存在.{0,8}风险|风险可控|无.{0,4}风险", text):
        return False
    return bool(_RISK_TITLE_RE.search(text))


def _cninfo_risk_scan(
    session,
    stock: dict[str, Any],
    *,
    org_id: str,
    column: str,
    timeout: float,
    now,
    max_age_days: int = 180,
    per_keyword: int = 8,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Search CNINFO titles for risk keywords so older risk filings are not cut by the latest-16 cap."""
    code = str(stock["symbol"])
    cutoff = now - timedelta(days=max_age_days)
    errors: list[str] = []
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for keyword in CNINFO_RISK_KEYWORDS:
        payload = {
            "pageNum": 1,
            "pageSize": per_keyword,
            "column": column,
            "tabName": "fulltext",
            "plate": "",
            "stock": f"{code},{org_id}",
            "searchkey": keyword,
            "secDate": "",
            "tdate": "",
            "type": "",
            "category": "",
            "trade": "",
            "seDate": "",
            "sortName": "",
            "sortType": "",
            "isHLtitle": "false",
        }
        try:
            resp = session.post(
                f"{CNINFO_BASE}/new/hisAnnouncement/query",
                data=payload,
                headers=_cninfo_headers(),
                timeout=timeout,
            )
            resp.raise_for_status()
            rows = (resp.json() or {}).get("announcements") or []
        except Exception as exc:  # noqa: BLE001
            errors.append(f"风险公告扫描({keyword}): {type(exc).__name__}: {str(exc)[:70]}")
            continue
        for row in rows:
            raw_title = re.sub(r"</?em>", "", str(row.get("announcementTitle") or ""))
            title = clean_text(raw_title)
            dt = parse_time_bj(row.get("announcementTime"))
            if not title or not dt or dt < cutoff:
                continue
            if not _is_risk_announcement_title(title):
                continue
            adjunct = str(row.get("adjunctUrl") or "").lstrip("/")
            ann_id = str(row.get("announcementId") or "")
            pdf_url = f"{CNINFO_STATIC}/{adjunct}" if adjunct else ""
            detail_url = (
                f"{CNINFO_BASE}/new/disclosure/detail?stockCode={code}"
                f"&announcementId={ann_id}&orgId={org_id}&announcementTime={int(dt.timestamp() * 1000)}"
            )
            url = pdf_url or detail_url
            key = canonical_url(url)
            if key in seen:
                continue
            seen.add(key)
            financial = is_financial_report_title(title)
            item = make_item(
                stock=stock,
                category="financial_report" if financial else "announcement",
                title=title,
                url=url,
                pdf_url=pdf_url,
                source="巨潮资讯网",
                source_type="exchange",
                provider="cninfo",
                published_at=dt,
                precision="day",
                snippet="上市公司在巨潮资讯网披露的正式公告，可点击查看原文 PDF。",
                extra={
                    "report_type": report_label(title) if financial else None,
                    "official_detail_url": detail_url,
                    "risk_scan": True,
                    "risk_keyword": keyword,
                },
            )
            if item:
                items.append(item)
    return items, errors


class FilingError(RuntimeError):
    pass


def _cninfo_headers() -> dict[str, str]:
    return {
        "Referer": "https://www.cninfo.com.cn/new/commonUrl?url=disclosure/list/notice",
        "Origin": CNINFO_BASE,
        "X-Requested-With": "XMLHttpRequest",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    }


def _cninfo_org_id(session, code: str, timeout: float) -> str:
    resp = session.post(
        f"{CNINFO_BASE}/new/information/topSearch/query",
        data={"keyWord": code, "maxSecNum": 10},
        headers=_cninfo_headers(),
        timeout=timeout,
    )
    resp.raise_for_status()
    rows = resp.json() or []
    for row in rows:
        if str(row.get("code", "")) == code and row.get("orgId"):
            return str(row["orgId"])
    raise FilingError(f"巨潮资讯未找到证券代码 {code}")


def _cninfo_query(session, *, code: str, org_id: str, column: str, page_size: int, category: str, timeout: float) -> list[dict[str, Any]]:
    payload = {
        "pageNum": 1,
        "pageSize": page_size,
        "column": column,
        "tabName": "fulltext",
        "plate": "",
        "stock": f"{code},{org_id}",
        "searchkey": "",
        "secDate": "",
        "tdate": "",
        "type": "",
        "category": category,
        "trade": "",
        "seDate": "",
        "sortName": "",
        "sortType": "",
        "isHLtitle": "true",
    }
    resp = session.post(
        f"{CNINFO_BASE}/new/hisAnnouncement/query",
        data=payload,
        headers=_cninfo_headers(),
        timeout=timeout,
    )
    resp.raise_for_status()
    data = resp.json() or {}
    return data.get("announcements") or []


def fetch_cninfo_filings(
    session,
    stock: dict[str, Any],
    *,
    announcement_count: int = 16,
    report_count: int = 5,
    timeout: float = 18,
    now=None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Collect official disclosures from CNINFO (法定信息披露平台)."""
    code = str(stock["symbol"])
    column = "sse" if str(stock.get("exchange", "")).upper() == "SH" else "szse"
    now = now or now_bj()
    errors: list[str] = []
    items: list[dict[str, Any]] = []
    org_id = _cninfo_org_id(session, code, timeout)

    raw_groups: list[tuple[list[dict[str, Any]], bool]] = []
    try:
        raw_groups.append((_cninfo_query(session, code=code, org_id=org_id, column=column, page_size=announcement_count, category="", timeout=timeout), False))
    except Exception as exc:  # noqa: BLE001
        errors.append(f"公告列表: {type(exc).__name__}: {str(exc)[:90]}")
    try:
        raw_groups.append((_cninfo_query(session, code=code, org_id=org_id, column=column, page_size=report_count, category=CNINFO_REPORT_CATEGORIES, timeout=timeout), True))
    except Exception as exc:  # noqa: BLE001
        errors.append(f"财报列表: {type(exc).__name__}: {str(exc)[:90]}")

    seen: set[str] = set()
    for rows, _from_report_query in raw_groups:
        for row in rows:
            title = clean_text(row.get("announcementTitle") or "")
            adjunct = str(row.get("adjunctUrl") or "").lstrip("/")
            ann_id = str(row.get("announcementId") or "")
            raw_time = row.get("announcementTime")
            dt = parse_time_bj(raw_time)
            if not title or not dt:
                continue
            pdf_url = f"{CNINFO_STATIC}/{adjunct}" if adjunct else ""
            detail_url = (
                f"{CNINFO_BASE}/new/disclosure/detail?stockCode={code}"
                f"&announcementId={ann_id}&orgId={org_id}&announcementTime={int(dt.timestamp() * 1000)}"
            )
            url = pdf_url or detail_url
            key = canonical_url(url)
            if key in seen:
                continue
            seen.add(key)
            financial = is_financial_report_title(title)
            category = "financial_report" if financial else "announcement"
            item = make_item(
                stock=stock,
                category=category,
                title=title,
                url=url,
                pdf_url=pdf_url,
                source="巨潮资讯网",
                source_type="exchange",
                provider="cninfo",
                published_at=dt,
                precision="day",
                snippet=f"上市公司在巨潮资讯网披露的{'定期报告/业绩公告' if financial else '正式公告'}，可点击查看原文 PDF。",
                extra={
                    "report_type": report_label(title) if financial else None,
                    "official_detail_url": detail_url,
                },
            )
            if item:
                items.append(item)

    # The latest-16 feed can crowd out less frequent risk filings (pledges,
    # impairment, terminations). Scan titles with risk keywords and merge the
    # real CNINFO disclosures within the last 180 days.
    try:
        risk_items, risk_errors = _cninfo_risk_scan(
            session, stock, org_id=org_id, column=column, timeout=timeout, now=now,
        )
        errors.extend(risk_errors)
        for item in risk_items:
            key = canonical_url(item["url"])
            if key in seen:
                continue
            seen.add(key)
            items.append(item)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"风险公告扫描: {type(exc).__name__}: {str(exc)[:80]}")

    if not items and errors:
        raise FilingError("；".join(errors))
    return items, errors


def fetch_eastmoney_filings(
    session,
    stock: dict[str, Any],
    *,
    max_items: int = 20,
    timeout: float = 18,
    ann_type: str = "A",
) -> list[dict[str, Any]]:
    """Fallback announcement provider when primary exchange feed fails (A-share / HK)."""
    code = str(stock["symbol"])
    url = (
        "https://np-anotice-stock.eastmoney.com/api/security/ann"
        f"?sr=-1&page_size={max_items}&page_index=1&ann_type={ann_type}&client_source=web"
        f"&stock_list={code}&f_node=0&s_node=0"
    )
    resp = session.get(url, headers={"Referer": "https://data.eastmoney.com/"}, timeout=timeout)
    resp.raise_for_status()
    rows = ((resp.json() or {}).get("data") or {}).get("list") or []
    items: list[dict[str, Any]] = []
    for row in rows:
        title = clean_text(row.get("title") or "")
        art_code = str(row.get("art_code") or "")
        dt = parse_time_bj(row.get("notice_date"))
        if not title or not dt or not art_code:
            continue
        financial = is_financial_report_title(title)
        detail_url = f"https://data.eastmoney.com/notices/detail/{code}/{art_code}.html"
        pdf_url = f"https://pdf.dfcfw.com/pdf/H2_{art_code}_1.pdf"
        item = make_item(
            stock=stock,
            category="financial_report" if financial else "announcement",
            title=title,
            url=detail_url,
            pdf_url=pdf_url,
            source="东方财富公告（转载）",
            source_type="media",
            provider="eastmoney_filings",
            published_at=dt,
            precision="day",
            snippet="东方财富转载的上市公司公告，原文以交易所披露为准。",
            extra={"report_type": report_label(title) if financial else None},
        )
        if item:
            items.append(item)
    if not items:
        raise FilingError("东方财富公告备用源为空")
    return items


def fetch_fund_announcements(
    session,
    stock: dict[str, Any],
    *,
    max_items: int = 20,
    timeout: float = 18,
) -> list[dict[str, Any]]:
    """Official fund disclosures for ETFs via Eastmoney Fund (天天基金)."""
    code = str(stock["symbol"])
    url = "https://api.fund.eastmoney.com/f10/JJGG"
    resp = session.get(
        url,
        params={"fundcode": code, "pageIndex": 1, "pageSize": max_items, "type": 0},
        headers={"Referer": f"https://fundf10.eastmoney.com/jjgg_{code}.html"},
        timeout=timeout,
    )
    resp.raise_for_status()
    rows = (resp.json() or {}).get("Data") or []
    items: list[dict[str, Any]] = []
    for row in rows:
        title = clean_text(row.get("TITLE") or "")
        ann_id = str(row.get("ID") or "")
        dt = parse_time_bj(row.get("PUBLISHDATE") or row.get("PUBLISHDATEDesc"))
        if not title or not ann_id or not dt:
            continue
        detail_url = f"https://fund.eastmoney.com/gonggao/{code},{ann_id}.html"
        financial = is_financial_report_title(title)
        item = make_item(
            stock=stock,
            category="financial_report" if financial else "announcement",
            title=title,
            url=detail_url,
            source="天天基金（基金公告）",
            source_type="exchange",
            provider="eastmoney_fund",
            published_at=dt,
            precision="day",
            snippet="基金在官方披露渠道发布的公告（招募说明书、基金合同、定期报告等），可点击查看原文。",
            extra={"report_type": report_label(title) if financial else None},
        )
        if item:
            items.append(item)
    if not items:
        raise FilingError(f"天天基金公告为空: {code}")
    return items


# ---------------------------------------------------------------------------
# Hong Kong Exchange (HKEXnews)
# ---------------------------------------------------------------------------
def _hkex_stock_id(session, code: str, timeout: float) -> int:
    url = (
        "https://www1.hkexnews.hk/search/prefix.do?"
        f"callback=callback&lang=ZH&type=A&name={code}&market=SEHK"
    )
    resp = session.get(url, headers={"Referer": "https://www1.hkexnews.hk/search/titlesearch.xhtml"}, timeout=timeout)
    resp.raise_for_status()
    text = resp.text.strip()
    match = re.search(r"\((\{.*\})\)", text, re.S)
    if not match:
        raise FilingError(f"港交所未找到股票代码 {code}")
    payload = json.loads(match.group(1))
    infos = payload.get("stockInfo") or []
    for info in infos:
        if str(info.get("code", "")).zfill(5) == code.zfill(5) and info.get("stockId"):
            return int(info["stockId"])
    raise FilingError(f"港交所未找到股票代码 {code}")


def fetch_hkex_filings(session, stock: dict[str, Any], *, max_items: int = 20, timeout: float = 18) -> list[dict[str, Any]]:
    code = str(stock["symbol"]).zfill(5)
    stock_id = _hkex_stock_id(session, code, timeout)
    today = now_bj()
    from_date = (today - timedelta(days=240)).strftime("%Y%m%d")
    to_date = today.strftime("%Y%m%d")
    url = (
        "https://www1.hkexnews.hk/search/titleSearchServlet.do?"
        "sortDir=0&sortByOptions=DateTime&category=0&market=SEHK"
        f"&stockId={stock_id}&documentType=-1&fromDate={from_date}&toDate={to_date}"
        f"&title=&searchType=0&t1code=-2&t2Gcode=-2&t2code=-2&rowRange={max_items}&lang=zh"
    )
    resp = session.get(url, headers={"Referer": "https://www1.hkexnews.hk/search/titlesearch.xhtml"}, timeout=timeout)
    resp.raise_for_status()
    text = resp.text
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise FilingError("港交所公告返回格式异常")
    data = json.loads(text[start : end + 1])
    rows = json.loads(data.get("result") or "[]")
    items: list[dict[str, Any]] = []
    for row in rows:
        title = clean_text(row.get("TITLE") or "")
        long_text = clean_text(row.get("LONG_TEXT") or "")
        if long_text and long_text not in title and len(long_text) < 80:
            title = f"{title}｜{long_text}" if title else long_text
        link = str(row.get("FILE_LINK") or "")
        raw_date = str(row.get("DATE_TIME") or "")
        dt = None
        match_dt = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?", raw_date)
        if match_dt:
            day, month, year, hour, minute = match_dt.groups()
            dt = parse_time_bj(f"{year}-{int(month):02d}-{int(day):02d} {int(hour or 0):02d}:{int(minute or 0):02d}")
        elif raw_date:
            dt = parse_time_bj(raw_date)
        if not title or not link or not dt:
            continue
        pdf_url = "https://www1.hkexnews.hk" + link if link.startswith("/") else link
        financial = is_financial_report_title(title) or bool(re.search(r"年報|年度報告|中期報告|季度報告|業績公告|業績快報|財務報表", title))
        item = make_item(
            stock=stock,
            category="financial_report" if financial else "announcement",
            title=title,
            url=pdf_url,
            pdf_url=pdf_url,
            source="香港交易所披露易",
            source_type="exchange",
            provider="hkex",
            published_at=dt,
            precision="minute",
            snippet="香港交易所披露易发布的发行人公告文件（PDF）。",
            extra={"report_type": report_label(title) if financial else None},
        )
        if item:
            items.append(item)
    return items


# ---------------------------------------------------------------------------
# US SEC EDGAR
# ---------------------------------------------------------------------------
_SEC_FORMS = {
    "10-K": "年度报告",
    "10-Q": "季度报告",
    "8-K": "重大事项",
    "6-K": "境外发行人临时报告",
    "20-F": "境外发行人年度报告",
    "40-F": "境外发行人年度报告",
    "DEF 14A": "股东大会委托书",
    "13F-HR": "持仓报告",
    "S-1": "注册文件",
    "424B4": "招股说明书",
}


def _sec_cik_map(session, timeout: float) -> dict[str, int]:
    resp = session.get(
        "https://www.sec.gov/files/company_tickers.json",
        headers={"User-Agent": BOT_UA, "Accept": "application/json"},
        timeout=timeout,
    )
    resp.raise_for_status()
    mapping: dict[str, int] = {}
    for entry in (resp.json() or {}).values():
        ticker = str(entry.get("ticker") or "").upper()
        if ticker and entry.get("cik_str"):
            mapping[ticker] = int(entry["cik_str"])
    return mapping


def fetch_sec_filings(session, stock: dict[str, Any], *, max_items: int = 12, timeout: float = 18) -> list[dict[str, Any]]:
    ticker = str(stock["symbol"]).upper()
    cik_map = _sec_cik_map(session, timeout)
    if ticker not in cik_map:
        raise FilingError(f"SEC 未找到股票代码 {ticker}")
    cik = cik_map[ticker]
    resp = session.get(
        f"https://data.sec.gov/submissions/CIK{cik:010d}.json",
        headers={"User-Agent": BOT_UA, "Accept": "application/json"},
        timeout=timeout,
    )
    resp.raise_for_status()
    data = resp.json()
    recent = data.get("filings", {}).get("recent") or {}
    forms = recent.get("form") or []
    dates = recent.get("filingDate") or []
    accessions = recent.get("accessionNumber") or []
    docs = recent.get("primaryDocument") or []
    descriptions = recent.get("primaryDocDescription") or []
    items: list[dict[str, Any]] = []
    for idx, form in enumerate(forms):
        if idx >= max_items * 3 or len(items) >= max_items:
            break
        if form not in _SEC_FORMS:
            continue
        raw_date = dates[idx] if idx < len(dates) else ""
        accession = (accessions[idx] if idx < len(accessions) else "").replace("-", "")
        doc = docs[idx] if idx < len(docs) else ""
        description = descriptions[idx] if idx < len(descriptions) else ""
        dt = parse_time_bj(raw_date)
        if not dt or not accession:
            continue
        doc_url = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{doc}" if doc else (
            f"https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/"
        )
        title = f"Form {form} · {_SEC_FORMS.get(form, '公告')}"
        if description:
            title += f"（{clean_text(description)}）"
        financial = form in ("10-K", "10-Q", "20-F", "40-F")
        item = make_item(
            stock=stock,
            category="financial_report" if financial else "announcement",
            title=title,
            url=doc_url,
            pdf_url=None,
            source="美国SEC EDGAR",
            source_type="exchange",
            provider="sec_edgar",
            published_at=dt,
            precision="day",
            snippet=f"{data.get('name', stock.get('name', ''))} 向美国证券交易委员会提交的 {form} 文件，可点击查看原文。",
            extra={"form_type": form, "report_type": _SEC_FORMS.get(form) if financial else None},
        )
        if item:
            items.append(item)
    return items


def fetch_filings(session, stock: dict[str, Any], settings: dict[str, Any], now=None) -> tuple[list[dict[str, Any]], list[str], str]:
    """Dispatch by market; returns (items, errors, provider_label)."""
    market = str(stock.get("market", "CN")).upper()
    timeout = float(settings.get("request_timeout_seconds", 18))
    if market == "CN" and str(stock.get("asset_type", "")).lower() == "etf":
        try:
            items = fetch_fund_announcements(
                session, stock,
                max_items=int(settings.get("announcement_count", 16)),
                timeout=timeout,
            )
            return items, [], "eastmoney_fund"
        except Exception as exc:  # noqa: BLE001
            return [], [f"天天基金公告: {type(exc).__name__}: {str(exc)[:100]}"], "eastmoney_fund"
    if market == "CN":
        try:
            items, errors = fetch_cninfo_filings(
                session, stock,
                announcement_count=int(settings.get("announcement_count", 16)),
                report_count=int(settings.get("financial_report_count", 5)),
                timeout=timeout, now=now,
            )
            return items, errors, "cninfo"
        except Exception as exc:  # noqa: BLE001
            first_error = f"巨潮资讯: {type(exc).__name__}: {str(exc)[:100]}"
            try:
                items = fetch_eastmoney_filings(session, stock, max_items=int(settings.get("announcement_count", 16)), timeout=timeout)
                return items, [first_error, "已切换东方财富公告备用源"], "eastmoney_filings"
            except Exception as exc2:  # noqa: BLE001
                return [], [first_error, f"东方财富备用源: {type(exc2).__name__}: {str(exc2)[:100]}"], "cninfo"
    if market == "HK":
        try:
            items = fetch_hkex_filings(session, stock, max_items=int(settings.get("announcement_count", 16)), timeout=timeout)
            return items, [], "hkex"
        except Exception as exc:  # noqa: BLE001
            try:
                items = fetch_eastmoney_filings(
                    session, stock, max_items=int(settings.get("announcement_count", 16)),
                    timeout=timeout, ann_type="H",
                )
                return items, ["港交所披露易暂不可用，已切换东方财富港股公告备用源"], "eastmoney_filings"
            except Exception as exc2:  # noqa: BLE001
                return [], [f"港交所披露易: {type(exc).__name__}: {str(exc)[:100]}", f"东方财富港股公告备用源: {type(exc2).__name__}: {str(exc2)[:100]}"], "hkex"
    items = fetch_sec_filings(session, stock, max_items=int(settings.get("announcement_count", 16)), timeout=timeout)
    return items, [], "sec_edgar"