"""Direct collectors for authoritative Chinese financial/regulatory websites.

Every adapter reads a public listing page (or its public JSON endpoint) and
returns only real items with a source URL and publish time.  A failure in one
site is isolated and reported; it never blocks other sources.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from typing import Any, Callable
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from .utils import clean_text, is_within_days, now_bj, parse_time_bj, response_text, sleep_brief, truncate


def _raw(
    *,
    title: str,
    url: str,
    source: str,
    published_at: Any,
    snippet: str = "",
    precision: str = "minute",
    source_type: str = "media",
    provider: str = "direct_site",
) -> dict[str, Any] | None:
    title = clean_text(title).strip(" -—·")
    url = clean_text(url)
    if not title or len(title) < 4 or not url.startswith(("http://", "https://")):
        return None
    dt = parse_time_bj(published_at)
    if not dt:
        return None
    return {
        "title": title,
        "url": url,
        "source": source,
        "published_at": dt.isoformat(timespec="seconds"),
        "published_ts": int(dt.timestamp()),
        "snippet": truncate(clean_text(snippet), 180),
        "precision": precision if precision in ("minute", "day") else "minute",
        "source_type": source_type,
        "provider": provider,
    }


def _get_soup(session, url: str, timeout: float) -> tuple[BeautifulSoup, str]:
    resp = session.get(url, headers={"Referer": url}, timeout=timeout)
    resp.raise_for_status()
    return BeautifulSoup(response_text(resp), "html.parser"), resp.url


def _year_month_day(month: int, day: int, now: datetime) -> str:
    year = now.year
    try:
        candidate = datetime(year, month, day)
        if candidate > now.replace(tzinfo=None) + timedelta(days=2):
            year -= 1
        return f"{year:04d}-{month:02d}-{day:02d}"
    except ValueError:
        return ""


# ---------------------------------------------------------------------------
# 1. 监管 + 证券官方
# ---------------------------------------------------------------------------
def fetch_csrc(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, _ = _get_soup(session, "https://www.csrc.gov.cn/csrc/index.shtml", timeout)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=re.compile(r"^/csrc/c100028/c\d+/content\.shtml$")):
        href = a.get("href") or ""
        if href in seen:
            continue
        seen.add(href)
        li = a.find_parent("li")
        date_node = li.select_one(".time") if li else None
        mmdd = re.search(r"(\d{1,2})-(\d{1,2})", clean_text(date_node.get_text(" ")) if date_node else "")
        if not mmdd:
            continue
        date_text = _year_month_day(int(mmdd.group(1)), int(mmdd.group(2)), now)
        title = a.get("title") or a.get_text(" ")
        item = _raw(
            title=title,
            url=urljoin("https://www.csrc.gov.cn/", href),
            source="证监会官网",
            published_at=date_text,
            precision="day",
            source_type="government",
        )
        if item:
            results.append(item)
    return results


def fetch_sse(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.sse.com.cn/aboutus/mediacenter/hotandd/", timeout)
    results: list[dict[str, Any]] = []
    for dd in soup.select("dd"):
        a = dd.find("a", href=re.compile(r"/aboutus/mediacenter/hotandd/c/"))
        if not a:
            continue
        date_node = dd.find("span")
        date_match = re.search(r"20\d{2}-\d{2}-\d{2}", clean_text(date_node.get_text(" ")) if date_node else "")
        if not date_match:
            continue
        item = _raw(
            title=a.get("title") or a.get_text(" "),
            url=urljoin(base, a.get("href") or ""),
            source="上交所",
            published_at=date_match.group(0),
            precision="day",
            source_type="exchange",
        )
        if item:
            results.append(item)
    return results


def fetch_szse(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    url = "https://www.szse.cn/aboutus/trends/news/index.html"
    resp = session.get(url, headers={"Referer": url}, timeout=timeout)
    resp.raise_for_status()
    html = response_text(resp)
    results: list[dict[str, Any]] = []
    pattern = re.compile(
        r"var\s+curHref\s*=\s*'([^']+)';.*?var\s+curTitle\s*=\s*'([^']+)';.*?</script>\s*"
        r"<span class=\"time\">\s*([\d-]+)\s*</span>",
        re.S,
    )
    for href, title, date_text in pattern.findall(html):
        title = title.replace("\\'", "'")
        item = _raw(
            title=title,
            url=urljoin(url, href),
            source="深交所",
            published_at=date_text,
            precision="day",
            source_type="exchange",
        )
        if item and item["url"] not in {x["url"] for x in results}:
            results.append(item)
    return results


def fetch_bse(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.bse.cn/", timeout)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=re.compile(r"^/important_news/\d+\.html$")):
        href = a.get("href") or ""
        if href in seen:
            continue
        seen.add(href)
        title_node = a.select_one(".notice-right-title")
        title = clean_text(title_node.get_text(" ")) if title_node else a.get_text(" ")
        if title.endswith("..."):
            title = title[:-3]
        descs = [clean_text(x.get_text(" ")) for x in a.select(".notice-right-desc")]
        date_text = ""
        snippet = ""
        for text in reversed(descs):
            m = re.search(r"20\d{2}-\d{2}-\d{2}", text)
            if m:
                date_text = m.group(0)
                break
        for text in descs:
            if not re.search(r"20\d{2}-\d{2}-\d{2}", text):
                snippet = text
                break
        item = _raw(
            title=title,
            url=urljoin(base, href),
            source="北交所",
            published_at=date_text,
            snippet=snippet,
            precision="day",
            source_type="exchange",
        )
        if item:
            results.append(item)
    return results


def fetch_investor(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.investor.org.cn/", timeout)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(href: str, title: str, date_text: str, snippet: str = "") -> None:
        href = href or ""
        if not href or href in seen:
            return
        item = _raw(
            title=title,
            url=urljoin(base, href),
            source="中国投资者网",
            published_at=date_text,
            snippet=snippet,
            precision="day",
            source_type="government",
        )
        if item:
            seen.add(href)
            results.append(item)

    # Structured "最新动态" cards.
    for a in soup.select("a.detail[href]"):
        title_node = a.select_one(".dt_right_title")
        date_node = a.select_one(".dt_right_time")
        info_node = a.select_one(".dt_right_info")
        date_match = re.search(r"20\d{2}-\d{2}-\d{2}", clean_text(date_node.get_text(" ")) if date_node else "")
        if date_match:
            add(
                a.get("href") or "",
                title_node.get_text(" ") if title_node else a.get_text(" "),
                date_match.group(0),
                info_node.get_text(" ") if info_node else "",
            )

    # Other homepage lists (证监会发布 / 投资者教育 / 解读).
    for a in soup.find_all("a", href=re.compile(r"^/(?:zczx|xxzx)/")):
        href = a.get("href") or ""
        title = clean_text(a.get("title") or a.get_text(" "))
        title = re.sub(r"\s*20\d{2}(?:-\d{2}-\d{2})?.*$", "", title).strip(" ·-")
        if not title or len(title) < 8 or href in seen:
            continue
        parent = a
        for _ in range(4):
            parent = parent.parent
            if not parent:
                break
            block = clean_text(parent.get_text(" "))
            date_match = re.search(r"20\d{2}-\d{2}-\d{2}", block)
            if date_match and len(block) <= 360:
                snippet = block.replace(title, "", 1).replace(date_match.group(0), "", 1)
                add(href, title, date_match.group(0), snippet)
                break
        if len(results) >= 20:
            break
    return results


GOV_SEARCH_URL = "https://sousuo.www.gov.cn/search-gov/data"


def fetch_gov_policy(session, query: str, timeout: float, now: datetime) -> list[dict[str, Any]]:
    """Search central-government policy documents for one industry query."""
    params = {
        "t": "zhengcelibrary",
        "q": query,
        "timetype": "timeqb",
        "sort": "pubtime",
        "sortType": "1",
        "searchfield": "",
        "p": 1,
        "n": 6,
        "type": "gwyzcwjk",
    }
    resp = session.get(GOV_SEARCH_URL, params=params, headers={"Referer": "https://sousuo.www.gov.cn/"}, timeout=timeout)
    resp.raise_for_status()
    payload = resp.json()
    cat_map = ((payload.get("searchVO") or {}).get("catMap") or {})
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for cat_name in ("gongwen", "bumenfile", "otherfile"):
        for row in ((cat_map.get(cat_name) or {}).get("listVO") or []):
            url = clean_text(row.get("url") or "")
            title = clean_text(row.get("title") or "")
            if not url or not title or url in seen:
                continue
            seen.add(url)
            date_text = clean_text(row.get("pubtimeStr") or "").replace(".", "-")
            item = _raw(
                title=title,
                url=url,
                source="中国政府网",
                published_at=date_text,
                snippet=clean_text(row.get("summary") or ""),
                precision="day",
                source_type="government",
                provider="gov_policy_search",
            )
            if item:
                results.append(item)
    return results


# ---------------------------------------------------------------------------
# 2. 证券专业权威媒体
# ---------------------------------------------------------------------------
def fetch_cs(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.cs.com.cn/", timeout)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=re.compile(r"/20\d{2}/\d{2}/\d{2}/detail_\d+\.html")):
        href = a.get("href") or ""
        url = urljoin(base, href)
        if url in seen:
            continue
        seen.add(url)
        title = a.get("title") or a.get_text(" ")
        date_match = re.search(r"/(20\d{2})/(\d{2})/(\d{2})/", href)
        if not date_match:
            continue
        date_text = f"{date_match.group(1)}-{date_match.group(2)}-{date_match.group(3)}"
        precision = "day"
        pub_value = date_text
        li = a.find_parent("li")
        em = li.find("em") if li else None
        hm = re.search(r"(\d{1,2}):(\d{2})", clean_text(em.get_text(" ")) if em else "")
        if hm:
            pub_value = f"{date_text} {int(hm.group(1)):02d}:{hm.group(2)}"
            precision = "minute"
        item = _raw(
            title=title,
            url=url,
            source="中证网",
            published_at=pub_value,
            precision=precision,
            provider="direct_site",
        )
        if item:
            results.append(item)
        if len(results) >= 80:
            break
    return results


def _cnstock_time(text: str, now: datetime) -> tuple[str, str]:
    text = clean_text(text)
    if not text:
        return "", "day"
    m = re.search(r"(\d+)\s*分钟前", text)
    if m:
        dt = now - timedelta(minutes=int(m.group(1)))
        return dt.isoformat(timespec="seconds"), "minute"
    m = re.search(r"(\d+)\s*小时前", text)
    if m:
        dt = now - timedelta(hours=int(m.group(1)))
        return dt.isoformat(timespec="seconds"), "minute"
    m = re.search(r"昨天\s*(\d{1,2}):(\d{2})", text)
    if m:
        dt = (now - timedelta(days=1)).replace(hour=int(m.group(1)), minute=int(m.group(2)), second=0, microsecond=0)
        return dt.isoformat(timespec="seconds"), "minute"
    m = re.fullmatch(r"(\d{1,2})-(\d{1,2})", text)
    if m:
        return _year_month_day(int(m.group(1)), int(m.group(2)), now), "day"
    m = re.fullmatch(r"(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?", text)
    if m:
        date_text = _year_month_day(int(m.group(1)), int(m.group(2)), now)
        return f"{date_text} {int(m.group(3)):02d}:{m.group(4)}", "minute"
    if re.fullmatch(r"20\d{2}-\d{2}-\d{2}", text):
        return text, "day"
    return "", "day"


def fetch_cnstock(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    resp = session.get("https://www.cnstock.com/", headers={"Referer": "https://www.cnstock.com/"}, timeout=timeout)
    resp.raise_for_status()
    html = response_text(resp)
    match = re.search(r'<script id="__NEXT_DATA__" type="application/json">(.*?)</script>', html, re.S)
    if not match:
        return []
    try:
        data = json.loads(match.group(1))
    except ValueError:
        return []
    rows: list[dict[str, Any]] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            if node.get("name") and node.get("contId") and isinstance(node.get("pubTime"), str):
                rows.append(node)
                return
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(data)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        cont_id = str(row.get("contId") or "").strip()
        if not cont_id or cont_id in seen:
            continue
        published, precision = _cnstock_time(str(row.get("pubTime") or ""), now)
        if not published:
            continue
        seen.add(cont_id)
        item = _raw(
            title=str(row.get("name") or ""),
            url=str(row.get("link") or "").strip() or f"https://www.cnstock.com/commonDetail/{cont_id}",
            source="上海证券报·中国证券网",
            published_at=published,
            snippet=str(row.get("summary") or ""),
            precision=precision,
        )
        if item:
            results.append(item)
    return results


def fetch_stcn(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.stcn.com/", timeout)
    links: list[tuple[str, str]] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=re.compile(r"/article/detail/\d+\.html")):
        url = urljoin(base, a.get("href") or "")
        title = clean_text(a.get("title") or a.get_text(" "))
        if url in seen or len(title) < 5:
            continue
        seen.add(url)
        links.append((url, title))
        if len(links) >= 28:
            break
    results: list[dict[str, Any]] = []
    for url, fallback_title in links:
        try:
            resp = session.get(url, headers={"Referer": base}, timeout=timeout)
            resp.raise_for_status()
            html = response_text(resp)
            page = BeautifulSoup(html, "html.parser")
            title_node = page.select_one(".detail-title") or page.select_one("h1")
            title = clean_text(title_node.get_text(" ")) if title_node else fallback_title
            info_node = page.select_one(".detail-info")
            info_text = clean_text(info_node.get_text(" ")) if info_node else clean_text(page.get_text(" "))
            date_match = re.search(r"(20\d{2}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})", info_text)
            if not date_match:
                date_match = re.search(r"(20\d{2}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})", clean_text(page.get_text(" ")))
            if not date_match:
                continue
            snippet = ""
            meta = page.find("meta", attrs={"name": "description"})
            if meta and meta.get("content"):
                snippet = meta.get("content") or ""
            if not snippet:
                para = page.select_one(".detail-content p, .article-content p, .content p")
                if para:
                    snippet = para.get_text(" ")
            item = _raw(
                title=title,
                url=url,
                source="证券时报网",
                published_at=f"{date_match.group(1)} {date_match.group(2)}",
                snippet=snippet,
                precision="minute",
            )
            if item:
                results.append(item)
        except Exception:  # noqa: BLE001
            continue
        finally:
            sleep_brief(0.08)
    return results


# ---------------------------------------------------------------------------
# 3. 快讯与综合财经媒体
# ---------------------------------------------------------------------------
def fetch_cls(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    api = "https://www.cls.cn/api/cache"
    resp = session.get(
        api,
        params={"rn": 20, "name": "telegraph"},
        headers={"Referer": "https://www.cls.cn/telegraph"},
        timeout=timeout,
    )
    resp.raise_for_status()
    payload = resp.json()
    rows = ((payload.get("data") or {}).get("roll_data") or [])
    results: list[dict[str, Any]] = []
    for row in rows:
        content = clean_text(row.get("brief") or row.get("content") or "")
        if not content:
            continue
        title = clean_text(row.get("title") or "")
        if not title:
            body = re.sub(r"^财联社\d+月\d+日电[，,]\s*", "", content)
            title = truncate(body, 54)
        item = _raw(
            title=title,
            url=f"https://www.cls.cn/detail/{row.get('id')}",
            source="财联社",
            published_at=row.get("ctime"),
            snippet=content,
            precision="minute",
        )
        if item:
            results.append(item)
    return results


def fetch_yicai(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    resp = session.get("https://www.yicai.com/", headers={"Referer": "https://www.yicai.com/"}, timeout=timeout)
    resp.raise_for_status()
    html = response_text(resp)
    rows: list[dict[str, Any]] = []
    for name in ("breakNews", "latestList"):
        match = re.search(r"var\s+" + name + r"\s*=\s*(\[.*?\]);", html, re.S)
        if not match:
            continue
        try:
            rows.extend(json.loads(match.group(1)))
        except ValueError:
            continue
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        title = clean_text(row.get("NewsTitle") or "")
        article_url = clean_text(row.get("url") or "")
        if not article_url and row.get("NewsID"):
            article_url = f"/news/{row.get('NewsID')}.html"
        url = urljoin("https://www.yicai.com/", article_url)
        if not title or url in seen:
            continue
        published = row.get("EntityPublishDate") or row.get("CreateDate") or ""
        item = _raw(
            title=title,
            url=url,
            source="第一财经",
            published_at=published,
            snippet=str(row.get("NewsNotes") or ""),
            precision="minute",
        )
        if item:
            seen.add(url)
            results.append(item)
    results.sort(key=lambda x: x["published_ts"], reverse=True)
    return results[:150]


def fetch_nbd(session, timeout: float, now: datetime) -> list[dict[str, Any]]:
    soup, base = _get_soup(session, "https://www.nbd.com.cn/", timeout)
    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for a in soup.find_all("a", href=re.compile(r"/articles/20\d{2}-\d{2}-\d{2}/\d+\.html")):
        href = a.get("href") or ""
        url = urljoin(base, href)
        if url in seen:
            continue
        title = a.get("title") or a.get_text(" ")
        date_match = re.search(r"/articles/(20\d{2}-\d{2}-\d{2})/", href)
        if not date_match:
            continue
        parent = a.find_parent("li")
        snippet = ""
        if parent:
            desc = parent.find("p", class_=re.compile("summary|desc|u-bottom-p"))
            if desc:
                snippet = desc.get_text(" ")
        item = _raw(
            title=title,
            url=url,
            source="每日经济新闻",
            published_at=date_match.group(1),
            snippet=snippet,
            precision="day",
        )
        if item:
            seen.add(url)
            results.append(item)
        if len(results) >= 60:
            break
    return results


# ---------------------------------------------------------------------------
# Orchestration
# ---------------------------------------------------------------------------
DIRECT_FETCHERS: list[tuple[str, str, str, Callable[..., list[dict[str, Any]]]]] = [
    ("csrc", "证监会官网", "official", fetch_csrc),
    ("sse", "上交所", "official", fetch_sse),
    ("szse", "深交所", "official", fetch_szse),
    ("bse", "北交所", "official", fetch_bse),
    ("investor", "中国投资者网", "official", fetch_investor),
    ("cs", "中证网", "professional", fetch_cs),
    ("cnstock", "上海证券报·中国证券网", "professional", fetch_cnstock),
    ("stcn", "证券时报网", "professional", fetch_stcn),
    ("cls", "财联社", "fast", fetch_cls),
    ("yicai", "第一财经", "fast", fetch_yicai),
    ("nbd", "每日经济新闻", "fast", fetch_nbd),
]


def collect_direct_articles(session, settings: dict[str, Any], now=None, logger=None) -> dict[str, Any]:
    """Fetch all direct sites once; per-stock matching happens in news.py."""
    now = now or now_bj()
    timeout = float(settings.get("request_timeout_seconds", 18))
    max_age = int(settings.get("news_max_age_days", 14))
    articles: list[dict[str, Any]] = []
    ok_sources: list[dict[str, Any]] = []
    failed_sources: list[dict[str, Any]] = []
    for key, label, group, func in DIRECT_FETCHERS:
        got = 0
        try:
            rows = func(session, timeout, now)
            got = len(rows)
            fresh = [x for x in rows if is_within_days(parse_time_bj(x.get("published_at")), max_age, now)]
            if rows:
                ok_sources.append({"key": key, "name": label, "group": group, "count": len(rows), "fresh": len(fresh)})
            else:
                failed_sources.append({"key": key, "name": label, "error": "页面未解析到条目"})
            articles.extend(rows)
        except Exception as exc:  # noqa: BLE001
            failed_sources.append({"key": key, "name": label, "error": f"{type(exc).__name__}: {str(exc)[:90]}"})
        if logger:
            logger(f"直达信源 {label}: 本次解析 {got} 条")
        sleep_brief(0.1)
    # de-dupe exact URLs, keeping first (more authoritative source order).
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for article in articles:
        url = article.get("url") or ""
        if url in seen:
            continue
        seen.add(url)
        unique.append(article)
    return {
        "articles": unique,
        "sources": ok_sources,
        "failed": failed_sources,
        "fetched_at": now.isoformat(timespec="seconds"),
    }