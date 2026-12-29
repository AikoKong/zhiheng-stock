"""Update pipeline: collect real data, analyse it, archive daily reports and write site data."""
from __future__ import annotations

import copy
import time
from datetime import timedelta
from pathlib import Path
from typing import Any

from .analyze import analyze_stock, build_industry_groups, build_overview
from .direct_sources import collect_direct_articles
from .filings import fetch_filings
from .models import CATEGORY_LABELS
from .news import collect_stock_news
from .official import fetch_official_news
from .quotes import (
    fetch_eastmoney_quote, fetch_history_with_fallback, fetch_quote_with_fallback,
    fetch_tencent_quotes, fetch_yahoo_quote,
)
from .utils import (
    TZ, clean_text, fmt_datetime, fmt_date, market_symbols, now_bj, now_iso,
    parse_time_bj, read_json, sleep_brief, truncate, write_json,
)

SCHEMA_VERSION = 1
DISCLAIMER = (
    "本网站仅对公开信息进行自动整理与规则化归纳：每条资讯均标注发布时间、来源和原文链接，"
    "行情与公告可能存在延迟，请以交易所、上市公司公告及数据源原文为准。"
    "“潜在利好/潜在利空/偏积极/偏谨慎”等均属分析判断，不构成投资建议，也不作为买卖指令。股市有风险，投资需谨慎。"
)


def load_config(path: Path) -> dict[str, Any]:
    config = read_json(path)
    if not isinstance(config, dict):
        raise ValueError(f"配置文件不存在或格式错误: {path}")
    stocks = config.get("stocks") or []
    if not stocks:
        raise ValueError("配置文件中没有股票")
    seen: set[str] = set()
    for stock in stocks:
        for field in ("symbol", "name", "market"):
            if not stock.get(field):
                raise ValueError(f"股票配置缺少字段 {field}: {stock}")
        key = f"{stock['market']}:{stock['symbol']}"
        if key in seen:
            raise ValueError(f"股票配置重复: {key}")
        seen.add(key)
    config.setdefault("settings", {})
    config.setdefault("site", {})
    config.setdefault("indices", [])
    return config


def _slot_label(now) -> str:
    return "早间版" if now.hour < 12 else "收盘后版"


def _latest_iso(values: list[str | None]) -> str | None:
    clean = [v for v in values if v]
    return max(clean) if clean else None


def _priority_prev_items(prev_stock: dict[str, Any] | None, categories: tuple[str, ...]) -> list[dict[str, Any]]:
    if not prev_stock:
        return []
    result = []
    for item in prev_stock.get("items") or []:
        if item.get("category") in categories:
            copied = copy.deepcopy(item)
            copied["is_stale"] = True
            copied["reused_from_last_success"] = True
            result.append(copied)
    return result


def _official_channels(stock: dict[str, Any]) -> list[dict[str, str]]:
    cfg = stock.get("official") or {}
    candidates = [
        ("公司官网", cfg.get("website")),
        (cfg.get("news_label") or "官网新闻", cfg.get("news_url")),
        ("投资者关系", cfg.get("ir_url")),
        ("财报与公告", cfg.get("financial_url")),
    ]
    channels: list[dict[str, str]] = []
    seen: set[str] = set()
    for label, url in candidates:
        url = str(url or "").strip()
        if not url or url in seen:
            continue
        seen.add(url)
        channels.append({"label": label, "url": url})
    return channels


def _failed_previous(prev: dict[str, Any], now, issues: list[dict[str, Any]], duration_ms: int) -> dict[str, Any]:
    """Return previous successful snapshot annotated as a failed refresh attempt."""
    degraded = copy.deepcopy(prev)
    previous_label = prev.get("generated_label") or prev.get("generated_at")
    # Keep the previous successful report's dates untouched; only record the
    # failed attempt separately so the UI can show "last successful update".
    degraded["run"] = {
        "attempted_at": now.isoformat(timespec="seconds"),
        "attempted_label": now.strftime("%Y-%m-%d %H:%M"),
        "status": "failed",
        "slot": _slot_label(now),
        "duration_ms": duration_ms,
        "last_success_at": prev.get("run", {}).get("last_success_at") or previous_label,
        "last_success_label": previous_label,
        "previous_report_date": prev.get("report_date"),
        "message": "本次自动更新全部数据源均未成功，页面继续展示最近一次成功报告；未使用任何虚构数据。",
        "issues": issues[:12],
    }
    status = copy.deepcopy(prev.get("status") or {})
    status["state"] = "failed"
    status["last_attempt"] = {
        "at": now.isoformat(timespec="seconds"),
        "issues": issues[:12],
        "last_success_at": degraded["run"]["last_success_at"],
        "last_success_label": previous_label,
    }
    degraded["status"] = status
    return degraded


def _empty_snapshot(config: dict[str, Any], now, issues: list[dict[str, Any]], duration_ms: int) -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "report_date": fmt_date(now),
        "report_date_label": f"{now.year}年{now.month}月{now.day}日",
        "generated_at": now.isoformat(timespec="seconds"),
        "generated_ts": int(now.timestamp()),
        "generated_label": now.strftime("%Y-%m-%d %H:%M"),
        "slot": _slot_label(now),
        "site": config.get("site", {}),
        "run": {
            "attempted_at": now.isoformat(timespec="seconds"),
            "attempted_label": now.strftime("%Y-%m-%d %H:%M"),
            "status": "failed",
            "slot": _slot_label(now),
            "duration_ms": duration_ms,
            "last_success_at": None,
            "last_success_label": None,
            "message": "首次更新未获取到任何有效公开数据，页面不会用虚构数据替代。",
            "issues": issues[:12],
        },
        "market": {"as_of": None, "last_success_at": None, "stale": True, "indices": []},
        "indices": [],
        "stocks": [],
        "overview": {
            "daily_summary": {"headline": "本次未获取到有效数据", "bullets": []},
            "top_news": [], "positive_factors": [], "negative_factors": [],
            "watch_factors": [], "events": [],
            "stats": {"watch_count": len(config.get("stocks") or []), "total_items": 0, "by_category": {}, "positive_factors": 0, "negative_factors": 0, "events": 0},
        },
        "industry_groups": [],
        "status": {"state": "failed", "issues": issues[:12], "sources": []},
        "disclaimer": DISCLAIMER,
    }


def collect_snapshot(
    config: dict[str, Any],
    site_dir: Path,
    *,
    now=None,
    logger=print,
) -> tuple[dict[str, Any], dict[str, Any]]:
    started = time.time()
    now = now or now_bj()
    now_text = now.isoformat(timespec="seconds")
    site_dir = Path(site_dir)
    data_dir = site_dir / "data"
    prev = read_json(data_dir / "latest.json") or {}
    prev_stocks = {str(s.get("symbol")): s for s in (prev.get("stocks") or []) if isinstance(s, dict)}
    prev_indices = {str(i.get("code")): i for i in (prev.get("indices") or []) if isinstance(i, dict)}
    settings = config.get("settings") or {}
    timeout = float(settings.get("request_timeout_seconds", 18))
    pause = float(settings.get("request_pause_seconds", 0.25))
    issues: list[dict[str, Any]] = []

    def add_issue(scope: str, source: str, message: str) -> None:
        msg = truncate(clean_text(message), 180)
        if not msg:
            return
        if any(i["scope"] == scope and i["source"] == source and i["message"] == msg for i in issues):
            return
        issues.append({"scope": scope, "source": source, "message": msg, "at": now_text})
        logger(f"  ! [{scope}/{source}] {msg}")

    # Requests sessions: one for general Chinese endpoints, one for SEC (different UA).
    from .utils import BOT_UA, make_session

    session = make_session()
    sec_session = make_session(user_agent=BOT_UA)

    # ------------------------------------------------------------------
    # 1. Quotes batch (indices + stocks) from Tencent, with fallbacks.
    # ------------------------------------------------------------------
    index_specs = []
    for idx in config.get("indices") or []:
        index_specs.append(
            {
                "code": str(idx.get("code") or idx.get("tencent")),
                "name": idx.get("name") or idx.get("code"),
                "tencent": idx.get("tencent"),
                "eastmoney": idx.get("eastmoney"),
                "yahoo": idx.get("yahoo"),
                "symbol": str(idx.get("code") or idx.get("tencent")),
                "market": "INDEX",
            }
        )
    stock_ids = {str(s["symbol"]): market_symbols(s) for s in config["stocks"]}
    batch_specs: list[dict[str, Any]] = []
    for stock in config["stocks"]:
        batch_specs.append(stock_ids[str(stock["symbol"])])
    batch_specs.extend(index_specs)

    quote_batch: dict[str, dict[str, Any]] = {}
    batch_error = ""
    try:
        quote_batch = fetch_tencent_quotes(session, batch_specs, timeout=timeout)
        logger(f"行情批量接口：腾讯行情返回 {len(quote_batch)} 个标的")
    except Exception as exc:  # noqa: BLE001
        batch_error = f"腾讯行情批量请求失败: {type(exc).__name__}: {str(exc)[:100]}"
        logger(f"  ! {batch_error}")
        add_issue("行情", "腾讯行情", batch_error)

    # ------------------------------------------------------------------
    # 2. Indices.
    # ------------------------------------------------------------------
    indices: list[dict[str, Any]] = []
    fresh_index_count = 0
    for spec in index_specs:
        key = spec.get("tencent") or ""
        quote = quote_batch.get(key)
        errors: list[str] = []
        if not quote:
            for label, func in (
                ("东方财富行情", lambda spec=spec: fetch_eastmoney_quote(session, spec.get("eastmoney") or "", "INDEX", timeout)),
                ("Yahoo Finance", lambda spec=spec: fetch_yahoo_quote(session, spec.get("yahoo") or "", "INDEX", timeout)),
            ):
                try:
                    quote = func()
                    if quote:
                        break
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"{label}: {type(exc).__name__}: {str(exc)[:60]}")
        if quote:
            fresh_index_count += 1
            indices.append(
                {
                    "code": spec["code"],
                    "name": spec["name"],
                    "price": quote.get("price"),
                    "change": quote.get("change"),
                    "change_pct": quote.get("change_pct"),
                    "prev_close": quote.get("prev_close"),
                    "as_of": quote.get("as_of"),
                    "source": quote.get("source"),
                    "source_url": quote.get("source_url"),
                    "stale": False,
                    "last_success_at": now_text,
                }
            )
        else:
            add_issue(spec["name"], "指数行情", "；".join(errors) or batch_error or "未返回数据")
            old = prev_indices.get(spec["code"])
            if old:
                reused = copy.deepcopy(old)
                reused["stale"] = True
                reused["last_success_at"] = old.get("last_success_at") or old.get("as_of")
                indices.append(reused)
            else:
                indices.append(
                    {
                        "code": spec["code"], "name": spec["name"], "price": None, "change": None,
                        "change_pct": None, "prev_close": None, "as_of": None, "source": None,
                        "source_url": None, "stale": True, "last_success_at": None,
                    }
                )
    index_last_success = _latest_iso([i.get("last_success_at") for i in indices])
    market = {
        "as_of": _latest_iso([i.get("as_of") for i in indices if not i.get("stale")]),
        "last_success_at": index_last_success,
        "stale": fresh_index_count == 0,
        "fresh_count": fresh_index_count,
    }

    # ------------------------------------------------------------------
    # 3. Per-stock collection.
    # ------------------------------------------------------------------
    stocks_payload: list[dict[str, Any]] = []
    fresh_quote_count = 0
    fresh_history_count = 0
    fresh_filings_count = 0
    fresh_official_count = 0
    fresh_news_count = 0
    fresh_filings_items = 0
    fresh_official_items = 0
    fresh_news_items = 0
    total_quotes_present = 0
    direct_hits_total = 0

    # Direct authoritative sources: fetched once and matched to each stock.
    logger("采集直达信源（证监会 / 交易所 / 中国投资者网 / 中国政府网 / 主流财经媒体）…")
    try:
        direct_result = collect_direct_articles(session, settings, now=now, logger=logger)
    except Exception as exc:  # noqa: BLE001
        direct_result = {"articles": [], "sources": [], "failed": [{"name": "直达信源", "error": str(exc)[:100]}], "fetched_at": None}
    direct_pool = direct_result.get("articles") or []
    direct_ok_count = len(direct_result.get("sources") or [])
    direct_failed = direct_result.get("failed") or []
    logger(f"直达信源完成：成功 {direct_ok_count} 个站点，共解析 {len(direct_pool)} 条")
    if direct_failed:
        failed_text = "；".join(f"{x.get('name')}: {x.get('error')}" for x in direct_failed[:4])
        add_issue("资讯", "直达信源", f"{len(direct_failed)} 个站点本次未抓取成功：{failed_text}")
    gov_cache: dict[str, list[dict[str, Any]]] = {}

    for stock in config["stocks"]:
        symbol = str(stock["symbol"])
        name = stock.get("name") or symbol
        market_code = str(stock.get("market", "CN")).upper()
        ids = stock_ids[symbol]
        prev_stock = prev_stocks.get(symbol)
        prev_items = (prev_stock or {}).get("items") or []
        currency = stock.get("currency") or ("CNY" if market_code == "CN" else ("HKD" if market_code == "HK" else "USD"))
        logger(f"采集 {name}（{symbol}）…")

        # --- Quote ---
        quote_errors: list[str] = []
        quote = quote_batch.get(ids.get("tencent") or "")
        if not quote:
            quote, quote_errors = fetch_quote_with_fallback(session, stock, timeout=timeout)
        if quote:
            quote = copy.deepcopy(quote)
            quote["name"] = name
            quote["code"] = symbol
            quote["currency"] = currency
            quote["stale"] = False
            quote["last_success_at"] = now_text
            fresh_quote_count += 1
            total_quotes_present += 1
        else:
            add_issue(name, "行情", "；".join(quote_errors) or batch_error or "未返回数据")
            old_quote = (prev_stock or {}).get("quote")
            if old_quote:
                quote = copy.deepcopy(old_quote)
                quote["currency"] = currency
                quote["stale"] = True
                quote["last_success_at"] = old_quote.get("last_success_at") or old_quote.get("as_of")
                quote["last_attempt_at"] = now_text
                total_quotes_present += 1

        # --- History ---
        hist_rows, hist_source, hist_errors = fetch_history_with_fallback(session, stock, count=65, timeout=timeout)
        if hist_rows:
            history = hist_rows
            history_stale = False
            history_last_success_at = now_text
            history_source = hist_source
            fresh_history_count += 1
        else:
            add_issue(name, "历史行情", "；".join(hist_errors) or "未返回数据")
            history = copy.deepcopy((prev_stock or {}).get("history") or [])
            history_stale = True
            history_last_success_at = (prev_stock or {}).get("history_last_success_at") or (
                history[-1]["date"] if history else None
            )
            history_source = (prev_stock or {}).get("history_source")

        # --- Announcements / financial reports ---
        filing_items: list[dict[str, Any]] = []
        filing_errors: list[str] = []
        filing_provider = "none"
        try:
            filing_items, filing_errors, filing_provider = fetch_filings(
                sec_session if market_code == "US" else session, stock, settings, now=now
            )
        except Exception as exc:  # noqa: BLE001
            filing_errors = [f"{type(exc).__name__}: {str(exc)[:120]}"]
        real_filing_errors = [e for e in filing_errors if "已切换" not in e]
        if filing_items:
            filings_stale = False
            filings_last_success_at = now_text
            fresh_filings_count += 1
            fresh_filings_items += len(filing_items)
            if real_filing_errors:
                add_issue(name, "公告与财报", "部分获取失败：" + "；".join(real_filing_errors[:2]))
        else:
            add_issue(name, "公告与财报", "；".join(filing_errors) or "未返回公告")
            reused = _priority_prev_items(prev_stock, ("announcement", "financial_report"))
            if reused:
                filing_items = reused
                filings_last_success_at = (prev_stock or {}).get("filings_last_success_at") or prev.get("generated_at")
            else:
                filings_last_success_at = None
            filings_stale = True

        # --- Official website news ---
        official_items: list[dict[str, Any]] = []
        official_note: str | None = None
        official_error: str | None = None
        try:
            official_items, official_note = fetch_official_news(session, stock, settings)
        except Exception as exc:  # noqa: BLE001
            official_error = f"{type(exc).__name__}: {str(exc)[:120]}"
        if official_error:
            add_issue(name, "官网新闻", official_error)
            reused = _priority_prev_items(prev_stock, ("official_news",))
            if reused:
                official_items = reused
                official_last_success_at = (prev_stock or {}).get("official_last_success_at") or prev.get("generated_at")
            else:
                official_last_success_at = None
            official_stale = True
        else:
            if official_items:
                official_stale = False
                official_last_success_at = now_text
                fresh_official_count += 1
                fresh_official_items += len(official_items)
            else:
                official_stale = True
                official_last_success_at = (prev_stock or {}).get("official_last_success_at")
                if not official_note:
                    add_issue(name, "官网新闻", "官网页面未解析到带日期的新闻")
                    reused = _priority_prev_items(prev_stock, ("official_news",))
                    if reused:
                        official_items = reused
                        official_last_success_at = (prev_stock or {}).get("official_last_success_at") or prev.get("generated_at")
        if not official_items and not official_note:
            official_note = "本次暂未抓取到官网新闻，请点击官方渠道查看。"

        # --- Media / industry / policy / competitor news ---
        try:
            news_res = collect_stock_news(
                session, stock, settings, now=now, direct_pool=direct_pool, gov_cache=gov_cache,
            )
            direct_hits_total += int(news_res.get("direct_hits") or 0)
        except Exception as exc:  # noqa: BLE001
            news_res = {
                "media": [], "industry": [], "policy": [], "competitor": [],
                "errors": [f"{type(exc).__name__}: {str(exc)[:120]}"],
                "query_count": 0, "raw_fetched": 0, "had_success": False,
            }
        news_items: list[dict[str, Any]] = []
        if news_res.get("had_success"):
            news_items = (
                list(news_res.get("media") or [])
                + list(news_res.get("policy") or [])
                + list(news_res.get("industry") or [])
                + list(news_res.get("competitor") or [])
            )
            news_stale = False
            news_last_success_at = now_text
            fresh_news_count += 1
            fresh_news_items += len(news_items)
            if news_res.get("errors"):
                add_issue(
                    name, "媒体报道/行业资讯",
                    f"{len(news_res['errors'])}/{news_res.get('query_count', 0)} 个查询失败："
                    + "；".join(str(e) for e in news_res["errors"][:2]),
                )
        else:
            add_issue(name, "媒体报道/行业资讯", "；".join(str(e) for e in (news_res.get("errors") or [])[:3]) or "资讯搜索全部失败")
            reused = _priority_prev_items(prev_stock, ("media", "industry", "policy", "competitor"))
            news_items = reused
            news_stale = True
            news_last_success_at = (prev_stock or {}).get("news_last_success_at") or prev.get("generated_at")
            if not reused:
                news_last_success_at = None

        raw_items = filing_items + official_items + news_items
        analyzed = analyze_stock(stock, raw_items, history, quote)
        payload = {
            "symbol": symbol,
            "code": symbol,
            "name": name,
            "market": market_code,
            "exchange": stock.get("exchange") or ids.get("exchange"),
            "currency": currency,
            "asset_type": stock.get("asset_type") or "stock",
            "role": stock.get("role") or "watch",
            "role_label": stock.get("role_label") or ("持仓" if stock.get("role") == "holding" else "择机跟踪"),
            "industry": stock.get("industry") or "",
            "industry_group": stock.get("industry_group") or stock.get("industry") or "",
            "profile": stock.get("profile") or "",
            "quote": quote,
            "history": history,
            "history_stale": history_stale,
            "history_last_success_at": history_last_success_at,
            "history_source": history_source,
            "official_channels": _official_channels(stock),
            "official_note": official_note,
            "official_stale": official_stale,
            "official_last_success_at": official_last_success_at,
            "filings_stale": filings_stale,
            "filings_last_success_at": filings_last_success_at,
            "filings_provider": filing_provider,
            "news_stale": news_stale,
            "news_last_success_at": news_last_success_at,
            "items": analyzed["items"],
            "events": analyzed["events"],
            "analysis": analyzed["analysis"],
            "counts": analyzed["counts"],
            "facts_summary": analyzed["facts_summary"],
            "positive_count": analyzed["positive_count"],
            "negative_count": analyzed["negative_count"],
            "watch_count": analyzed["watch_count"],
            "_config": stock,
        }
        stocks_payload.append(payload)
        logger(
            f"  → {name}: 资讯 {len(analyzed['items'])} 条（公告/财报 {analyzed['counts'].get('announcement', 0) + analyzed['counts'].get('financial_report', 0)}，"
            f"官网 {analyzed['counts'].get('official_news', 0)}，媒体 {analyzed['counts'].get('media', 0)}，"
            f"行业/政策/对手 {analyzed['counts'].get('industry', 0) + analyzed['counts'].get('policy', 0) + analyzed['counts'].get('competitor', 0)}）"
        )
        sleep_brief(pause * 0.4)

    # ------------------------------------------------------------------
    # 4. Overview, industry groups, status.
    # ------------------------------------------------------------------
    overview = build_overview(stocks_payload)
    industry_groups = build_industry_groups(stocks_payload)
    for stock_payload in stocks_payload:
        stock_payload.pop("_config", None)

    quote_last_success = _latest_iso(
        [(s.get("quote") or {}).get("last_success_at") for s in stocks_payload] + [index_last_success]
    )
    filings_last_success = _latest_iso([s.get("filings_last_success_at") for s in stocks_payload])
    official_last_success = _latest_iso([s.get("official_last_success_at") for s in stocks_payload])
    news_last_success = _latest_iso([s.get("news_last_success_at") for s in stocks_payload])

    quotes_ok = fresh_quote_count + fresh_index_count > 0
    filings_ok = fresh_filings_count > 0
    official_ok = fresh_official_count > 0
    news_ok = fresh_news_count > 0
    sources = [
        {
            "id": "quotes",
            "name": "行情数据（腾讯行情，备用东方财富 / Yahoo Finance）",
            "ok": quotes_ok,
            "count": total_quotes_present + fresh_index_count,
            "last_success_at": quote_last_success,
        },
        {
            "id": "filings",
            "name": "交易所公告与财报（巨潮资讯 / 港交所披露易 / SEC EDGAR）",
            "ok": filings_ok,
            "count": fresh_filings_items,
            "last_success_at": filings_last_success,
        },
        {
            "id": "official",
            "name": "上市公司官网新闻",
            "ok": official_ok,
            "count": fresh_official_items,
            "last_success_at": official_last_success,
        },
        {
            "id": "news",
            "name": "公开资讯搜索（东方财富资讯，含媒体 / 行业 / 政策 / 竞争对手）",
            "ok": news_ok,
            "count": fresh_news_items,
            "last_success_at": news_last_success,
        },
        {
            "id": "direct",
            "name": "权威直达信源（证监会 / 交易所 / 投资者网 / 中国政府网 / 中证网 / 上证报 / 证券时报 / 财联社 / 一财 / 每经）",
            "ok": direct_ok_count > 0,
            "count": len(direct_pool),
            "last_success_at": direct_result.get("fetched_at") if direct_ok_count > 0 else None,
        },
    ]

    fresh_signals = (
        fresh_quote_count + fresh_history_count + fresh_filings_count + fresh_official_count + fresh_news_count
    )
    duration_ms = int((time.time() - started) * 1000)

    if fresh_signals == 0:
        if prev:
            degraded = _failed_previous(prev, now, issues, duration_ms)
            return degraded, {"mode": "failed_previous", "issues": issues, "fresh_signals": 0}
        return _empty_snapshot(config, now, issues, duration_ms), {"mode": "failed_empty", "issues": issues, "fresh_signals": 0}

    state = "ok" if not issues else "partial"
    report_date = fmt_date(now)
    snapshot: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "report_date": report_date,
        "report_date_label": f"{now.year}年{now.month}月{now.day}日",
        "generated_at": now_text,
        "generated_ts": int(now.timestamp()),
        "generated_label": now.strftime("%Y-%m-%d %H:%M"),
        "slot": _slot_label(now),
        "site": config.get("site", {}),
        "run": {
            "attempted_at": now_text,
            "attempted_label": now.strftime("%Y-%m-%d %H:%M"),
            "status": state,
            "slot": _slot_label(now),
            "duration_ms": duration_ms,
            "last_success_at": now_text,
            "last_success_label": now.strftime("%Y-%m-%d %H:%M"),
            "fresh_signals": fresh_signals,
            "fresh": {
                "quotes": fresh_quote_count,
                "history": fresh_history_count,
                "filings": fresh_filings_count,
                "official": fresh_official_count,
                "news": fresh_news_count,
                "indices": fresh_index_count,
            },
            "message": (
                "全部数据源更新成功。" if state == "ok"
                else f"部分数据源本次未更新（共 {len(issues)} 项），相关板块保留最近一次成功数据并已标注更新时间。"
            ),
        },
        "market": market,
        "indices": indices,
        "stocks": stocks_payload,
        "overview": overview,
        "industry_groups": industry_groups,
        "status": {
            "state": state,
            "issues": issues,
            "issues_total": len(issues),
            "sources": sources,
            "checked_at": now_text,
        },
        "disclaimer": DISCLAIMER,
    }
    logger(
        f"本次更新：{report_date} {_slot_label(now)}，状态={state}，"
        f"资讯 {overview['stats']['total_items']} 条，问题 {len(issues)} 项，耗时 {duration_ms / 1000:.1f}s"
    )
    return snapshot, {"mode": "updated", "issues": issues, "fresh_signals": fresh_signals}


def _index_entry(snapshot: dict[str, Any]) -> dict[str, Any]:
    overview = snapshot.get("overview") or {}
    bullets = (overview.get("daily_summary") or {}).get("bullets") or []
    stats = overview.get("stats") or {}
    highlights = [
        f"{b.get('stock_name', '')}：{truncate(b.get('title', ''), 34)}"
        for b in bullets[:3]
    ]
    return {
        "date": snapshot.get("report_date"),
        "generated_at": snapshot.get("generated_at"),
        "generated_label": snapshot.get("generated_label"),
        "slot": snapshot.get("slot"),
        "status": (snapshot.get("run") or {}).get("status"),
        "headline": (overview.get("daily_summary") or {}).get("headline") or "",
        "total_items": stats.get("total_items", 0),
        "watch_count": stats.get("watch_count", 0),
        "positive_factors": stats.get("positive_factors", 0),
        "negative_factors": stats.get("negative_factors", 0),
        "events": stats.get("events", 0),
        "highlights": highlights,
        "file": f"history/{snapshot.get('report_date')}.json",
    }


def archive_snapshot(snapshot: dict[str, Any], site_dir: Path, settings: dict[str, Any], now=None) -> dict[str, Any]:
    """Write history/{date}.json, prune old files and rebuild index.json."""
    data_dir = Path(site_dir) / "data"
    history_dir = data_dir / "history"
    history_dir.mkdir(parents=True, exist_ok=True)
    report_date = snapshot["report_date"]
    write_json(history_dir / f"{report_date}.json", snapshot)

    index = read_json(data_dir / "index.json") or {}
    entries = {e["date"]: e for e in (index.get("entries") or []) if isinstance(e, dict) and e.get("date")}
    entries[report_date] = _index_entry(snapshot)

    keep_days = int(settings.get("history_keep_days", 180))
    reference = now or now_bj()
    cutoff = (reference - timedelta(days=keep_days)).strftime("%Y-%m-%d")
    kept = [e for d, e in entries.items() if d >= cutoff]
    kept.sort(key=lambda e: e.get("date", ""), reverse=True)
    valid_dates = {e["date"] for e in kept}
    for path in history_dir.glob("*.json"):
        if path.stem not in valid_dates:
            try:
                path.unlink()
            except OSError:
                pass

    index_payload = {
        "schema_version": SCHEMA_VERSION,
        "updated_at": snapshot.get("generated_at"),
        "latest": report_date,
        "total": len(kept),
        "entries": kept,
    }
    write_json(data_dir / "index.json", index_payload)
    return index_payload


def save_snapshot(snapshot: dict[str, Any], site_dir: Path, config: dict[str, Any], *, mode: str, now=None) -> dict[str, Any]:
    data_dir = Path(site_dir) / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    if mode == "updated":
        index = archive_snapshot(snapshot, site_dir, config.get("settings") or {}, now=now)
        write_json(data_dir / "latest.json", snapshot)
        return index
    # Failed refresh: keep archive untouched and only update latest.json with the stale banner.
    write_json(data_dir / "latest.json", snapshot)
    return read_json(data_dir / "index.json") or {"entries": []}


def audit_snapshot(snapshot: dict[str, Any]) -> list[str]:
    """Return a list of data-quality problems (used by the update CLI and tests)."""
    problems: list[str] = []
    for stock in snapshot.get("stocks") or []:
        for item in stock.get("items") or []:
            for field in ("title", "url", "source", "published_at", "category", "bias"):
                if not item.get(field):
                    problems.append(f"{stock.get('name')}: 条目缺少 {field}: {item.get('title', '')[:30]}")
            if item.get("category") == "financial_report" and not item.get("pdf_url") and stock.get("market") == "CN":
                # CNINFO detail links can still be valid; PDF absence is noted, not fatal.
                pass
    return problems