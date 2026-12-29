"""Media, industry, policy and competitor news collection via public search feeds."""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlsplit, quote as urlquote

from .models import CATEGORY_ORDER, make_item
from .utils import (
    canonical_url, clean_text, is_within_days, normalize_title, now_bj,
    parse_time_bj, sleep_brief, title_similarity, truncate,
)

EM_SEARCH_URL = "https://search-api-web.eastmoney.com/search/jsonp?cb=zh&param={param}"

POLICY_SIGNAL_RE = re.compile(
    r"(政策|监管|新规|规定|办法|通知|意见|规划|条例|草案|征求意见|总局|证监会|央行|国务院|"
    r"发改委|工信部|商务部|财政部|医保局|药监局|能源局|金融监管总局|以旧换新|消费税|关税|"
    r"集采|医保谈判|补贴|立法|修订|座谈会|工作会议|专项行动|指导意见|实施细则|改革)",
    re.I,
)


class NewsError(RuntimeError):
    pass


def _decode_jsonp(text: str) -> dict[str, Any]:
    start, end = text.find("("), text.rfind(")")
    if start < 0 or end <= start:
        raise NewsError("资讯搜索返回格式异常")
    try:
        return json.loads(text[start + 1 : end])
    except ValueError as exc:
        raise NewsError(f"资讯搜索 JSON 解析失败: {exc}") from exc


def search_eastmoney(session, keyword: str, *, sort: str = "time", page_size: int = 8, timeout: float = 18) -> list[dict[str, Any]]:
    """Search Eastmoney's public article index.

    ``sort='time'`` returns newest first; ``sort='default'`` behaves closer to
    relevance for multi-keyword queries. Results are always real indexed
    articles; callers apply strict keyword filters afterwards.
    """
    payload = {
        "uid": "",
        "keyword": keyword,
        "type": ["cmsArticleWebOld"],
        "client": "web",
        "clientType": "web",
        "clientVersion": "curr",
        "param": {
            "cmsArticleWebOld": {
                "searchScope": "default",
                "sort": sort,
                "pageIndex": 1,
                "pageSize": max(1, min(int(page_size), 10)),
                "preTag": "",
                "postTag": "",
            }
        },
    }
    url = EM_SEARCH_URL.format(param=urlquote(json.dumps(payload, ensure_ascii=False)))
    resp = session.get(url, headers={"Referer": "https://so.eastmoney.com/"}, timeout=timeout)
    resp.raise_for_status()
    data = _decode_jsonp(resp.text)
    rows = ((data.get("result") or {}).get("cmsArticleWebOld")) or []
    results: list[dict[str, Any]] = []
    for row in rows:
        title = clean_text(row.get("title") or "")
        article_url = clean_text(row.get("url") or "")
        date_text = clean_text(row.get("date") or "")
        if not title or not article_url or not date_text:
            continue
        results.append(
            {
                "title": title,
                "url": article_url,
                "date": date_text,
                "source": clean_text(row.get("mediaName") or "东方财富资讯"),
                "snippet": clean_text(row.get("content") or ""),
            }
        )
    return results


def _contains_any(text: str, keywords: list[str]) -> bool:
    lowered = text.lower()
    for keyword in keywords:
        kw = clean_text(keyword).lower()
        if kw and kw in lowered:
            return True
    return False


def _is_government_source(url: str, source: str) -> bool:
    host = urlsplit(url).netloc.lower()
    if host.endswith(".gov.cn") or host.endswith(".gov"):
        return True
    return bool(re.search(r"政府|国务院|证监会|金融监管总局|人民银行|发改委|工信部|商务部|财政部|医保局|药监局|能源局", source))


def _item_from_raw(
    stock: dict[str, Any],
    raw: dict[str, Any],
    category: str,
    *,
    competitor: str = "",
    query: str = "",
) -> dict[str, Any] | None:
    government = _is_government_source(raw["url"], raw["source"])
    snippet = truncate(raw.get("snippet", ""), 170)
    return make_item(
        stock=stock,
        category=category,
        title=raw["title"],
        url=raw["url"],
        source=raw["source"],
        source_type="government" if government else "media",
        provider="eastmoney_search",
        published_at=raw["date"],
        precision="minute",
        snippet=snippet,
        competitor=competitor,
        extra={"search_query": query} if query else None,
    )


def _dedupe_scored(candidates: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """Deduplicate by URL and title similarity, preferring higher-priority categories."""
    ordered = sorted(
        candidates,
        key=lambda x: (
            CATEGORY_ORDER.get(x.get("category", ""), 99),
            -int(x.get("published_ts") or 0),
        ),
    )
    kept: list[dict[str, Any]] = []
    for item in ordered:
        duplicate = False
        for existing in kept:
            if item.get("canonical_url") and item["canonical_url"] == existing.get("canonical_url"):
                duplicate = True
                break
            if title_similarity(item.get("title", ""), existing.get("title", "")) >= 0.76:
                duplicate = True
                break
        if not duplicate:
            kept.append(item)
    kept.sort(key=lambda x: int(x.get("published_ts") or 0), reverse=True)
    return kept[:limit]


def collect_stock_news(session, stock: dict[str, Any], settings: dict[str, Any], now=None) -> dict[str, Any]:
    """Collect and classify stock-specific, industry, policy and competitor news."""
    now = now or now_bj()
    timeout = float(settings.get("request_timeout_seconds", 18))
    pause = float(settings.get("request_pause_seconds", 0.25))
    max_age = int(settings.get("news_max_age_days", 14))
    name = stock.get("name", "")
    symbol = str(stock.get("symbol", ""))
    keywords = [str(k) for k in (stock.get("keywords") or []) if str(k).strip()]
    if name and name not in keywords:
        keywords.insert(0, name)

    errors: list[str] = []
    raw_fetched = 0
    query_count = 0

    def run_query(keyword: str, sort: str, page_size: int) -> list[dict[str, Any]]:
        nonlocal raw_fetched, query_count
        query_count += 1
        try:
            rows = search_eastmoney(session, keyword, sort=sort, page_size=page_size, timeout=timeout)
            raw_fetched += len(rows)
            return rows
        except Exception as exc:  # noqa: BLE001
            errors.append(f"“{keyword}”: {type(exc).__name__}: {str(exc)[:70]}")
            return []
        finally:
            sleep_brief(pause)

    # 1) Stock-specific media coverage.
    media_candidates: list[dict[str, Any]] = []
    for query in stock.get("media_queries") or [name]:
        for raw in run_query(query, "time", 10):
            text = f"{raw['title']} {raw['snippet']}"
            if name not in text and symbol not in text:
                continue
            item = _item_from_raw(stock, raw, "media", query=query)
            if item and is_within_days(parse_time_bj(item["published_at"]), max_age, now):
                media_candidates.append(item)

    # 2) Industry news (relevant to the company's industry keywords).
    industry_candidates: list[dict[str, Any]] = []
    for query in stock.get("industry_queries") or []:
        for raw in run_query(query, "default", 8):
            text = f"{raw['title']} {raw['snippet']}"
            if not _contains_any(text, keywords):
                continue
            # Items specifically about this company are handled as media news.
            if name and name in raw["title"]:
                continue
            item = _item_from_raw(stock, raw, "industry", query=query)
            if item and is_within_days(parse_time_bj(item["published_at"]), max_age, now):
                industry_candidates.append(item)

    # 3) Policy / regulatory news: must carry both an industry keyword and a policy signal.
    policy_candidates: list[dict[str, Any]] = []
    for query in stock.get("policy_queries") or []:
        for raw in run_query(query, "default", 8):
            text = f"{raw['title']} {raw['snippet']}"
            if not _contains_any(text, keywords):
                continue
            if not POLICY_SIGNAL_RE.search(text):
                continue
            if name and name in raw["title"]:
                continue
            item = _item_from_raw(stock, raw, "policy", query=query)
            if item and is_within_days(parse_time_bj(item["published_at"]), max_age, now):
                policy_candidates.append(item)

    # 4) Competitor news, bounded per competitor.
    comp_max_age = max(max_age, 30)
    competitor_candidates: list[dict[str, Any]] = []
    for comp in (stock.get("competitors") or [])[:3]:
        comp_name = clean_text(comp.get("name") or "")
        if not comp_name:
            continue
        # Search the competitor's exact name with relevance sort. Multi-keyword
        # or time-sorted queries drift to unrelated latest articles.
        query = comp_name
        comp_hits: list[dict[str, Any]] = []
        for raw in run_query(query, "default", 8):
            if comp_name not in raw["title"]:
                continue
            item = _item_from_raw(stock, raw, "competitor", competitor=comp_name, query=query)
            if item and is_within_days(parse_time_bj(item["published_at"]), comp_max_age, now):
                comp_hits.append(item)
        competitor_candidates.extend(_dedupe_scored(comp_hits, 2))

    media = _dedupe_scored(media_candidates, int(settings.get("max_media_items", 10)))
    policy = _dedupe_scored(policy_candidates, int(settings.get("max_policy_items", 4)))
    # Avoid repeating a policy item as generic industry news.
    policy_urls = {item.get("canonical_url") for item in policy}
    policy_titles = [item.get("title", "") for item in policy]
    filtered_industry = []
    for item in _dedupe_scored(industry_candidates, 20):
        if item.get("canonical_url") in policy_urls:
            continue
        if any(title_similarity(item.get("title", ""), t) >= 0.76 for t in policy_titles):
            continue
        filtered_industry.append(item)
    industry = filtered_industry[: int(settings.get("max_industry_items", 5))]
    competitor = _dedupe_scored(competitor_candidates, int(settings.get("max_competitor_items", 4)))

    # Global de-dupe across categories in priority order (filings/official handled separately).
    combined: list[dict[str, Any]] = []
    for group in (media, policy, industry, competitor):
        combined.extend(group)
    combined = _dedupe_scored(combined, 1000)
    buckets = {
        "media": [i for i in combined if i["category"] == "media"],
        "industry": [i for i in combined if i["category"] == "industry"],
        "policy": [i for i in combined if i["category"] == "policy"],
        "competitor": [i for i in combined if i["category"] == "competitor"],
    }
    return {
        **buckets,
        "errors": errors,
        "query_count": query_count,
        "raw_fetched": raw_fetched,
        "had_success": query_count > len(errors),
    }