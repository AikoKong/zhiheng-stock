"""Market quotes and daily price history providers."""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import quote as urlquote

from .utils import (
    TZ, clean_text, fmt_datetime, market_symbols, now_bj, parse_time_bj,
    pct_change, response_text, round_opt, safe_float,
)

TENCENT_QUOTE_URL = "https://qt.gtimg.cn/q={keys}"
TENCENT_KLINE_URL = (
    "https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param={key},day,,,{count},qfq"
)
EASTMONEY_QUOTE_URL = (
    "https://push2.eastmoney.com/api/qt/stock/get?secid={secid}&fltt=2&invt=2"
    "&fields=f43,f44,f45,f46,f47,f48,f57,f58,f60,f86,f116,f117,f162,f167,f168,f169,f170"
)
EASTMONEY_KLINE_URL = (
    "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid={secid}&klt=101&fqt=1"
    "&lmt={count}&end=20500101&fields1=f1,f2,f3,f4,f5,f6"
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61"
)
YAHOO_CHART_URL = (
    "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    "?range=3mo&interval=1d&includePrePost=false&events=div%2Csplit"
)


class QuoteError(RuntimeError):
    pass


def _parse_tencent_time(raw: str) -> str | None:
    raw = (raw or "").strip()
    if not raw:
        return None
    dt = parse_time_bj(raw)
    return fmt_datetime(dt) if dt else raw


def parse_tencent_quote(key: str, payload: str, market: str = "CN") -> dict[str, Any] | None:
    fields = payload.split("~")
    if len(fields) < 35:
        return None
    code = clean_text(fields[2])
    price = safe_float(fields[3])
    prev_close = safe_float(fields[4])
    if price is None or price <= 0:
        return None
    change = safe_float(fields[31])
    change_pct = safe_float(fields[32])
    if change is None and prev_close is not None:
        change = price - prev_close
    if change_pct is None and prev_close not in (None, 0):
        change_pct = (price - prev_close) / prev_close * 100.0
    volume = safe_float(fields[36]) if len(fields) > 36 else safe_float(fields[6])
    amount_raw = safe_float(fields[37]) if len(fields) > 37 else None
    amount = amount_raw * 10000.0 if (amount_raw is not None and market == "CN") else amount_raw
    turnover = safe_float(fields[38]) if len(fields) > 38 else None
    pe = safe_float(fields[39]) if len(fields) > 39 else None
    market_cap_raw = safe_float(fields[45]) if len(fields) > 45 else None
    market_cap = market_cap_raw * 1e8 if market_cap_raw is not None and market_cap_raw > 0 else None
    pb = safe_float(fields[46]) if (len(fields) > 46 and market == "CN") else None
    if market == "CN" and pb is not None and (pb <= 0 or pb > 500):
        pb = None
    currency = "CNY" if market == "CN" else ("HKD" if market == "HK" else "USD")
    volume_unit = "手" if market == "CN" else "股"
    return {
        "name": clean_text(fields[1]),
        "code": code or key,
        "price": round(price, 4),
        "prev_close": round_opt(prev_close, 4),
        "open": round_opt(safe_float(fields[5]), 4),
        "high": round_opt(safe_float(fields[33]), 4),
        "low": round_opt(safe_float(fields[34]), 4),
        "change": round_opt(change, 4),
        "change_pct": round_opt(change_pct, 2),
        "volume": volume,
        "volume_unit": volume_unit,
        "amount": round_opt(amount, 2),
        "turnover_pct": round_opt(turnover, 2) if turnover else None,
        "pe": round_opt(pe, 2) if pe and pe > 0 else None,
        "pb": round_opt(pb, 2) if pb is not None else None,
        "market_cap": round_opt(market_cap, 0) if market_cap else None,
        "currency": currency,
        "as_of": _parse_tencent_time(fields[30]) if len(fields) > 30 else None,
        "source": "腾讯行情",
        "source_url": f"https://gu.qq.com/{key}",
    }


def fetch_tencent_quotes(session, symbols: list[dict[str, str] | str], timeout: float = 18) -> dict[str, dict[str, Any]]:
    """Fetch a batch of Tencent quote strings.

    ``symbols`` can be a list of provider keys (``sh600519``) or mapping dicts
    carrying ``tencent`` / ``market``. Returns {provider_key: quote}.
    """
    normalized: list[tuple[str, str, str]] = []
    for item in symbols:
        if isinstance(item, str):
            key = item
            market = "HK" if key.startswith("hk") else ("US" if key.startswith("us") else "CN")
            normalized.append((key, market, key))
        else:
            key = item.get("tencent") or ""
            if key:
                normalized.append((key, item.get("market", "CN"), item.get("symbol") or key))
    if not normalized:
        return {}
    url = TENCENT_QUOTE_URL.format(keys=",".join(k for k, _, _ in normalized))
    resp = session.get(url, headers={"Referer": "https://gu.qq.com/"}, timeout=timeout)
    resp.raise_for_status()
    text = response_text(resp, encoding="gbk")
    parsed: dict[str, dict[str, Any]] = {}
    for match in re.finditer(r'v_([A-Za-z0-9_.]+)="([^"]*)"', text):
        raw_key, payload = match.group(1), match.group(2)
        lookup = {k.lower(): (k, m) for k, m, _ in normalized}
        hit = lookup.get(raw_key.lower())
        if not hit:
            continue
        quote = parse_tencent_quote(raw_key, payload, hit[1])
        if quote:
            quote["provider_key"] = hit[0]
            parsed[hit[0]] = quote
    if not parsed:
        raise QuoteError("腾讯行情返回为空")
    return parsed


def fetch_eastmoney_quote(session, secid: str, market: str, timeout: float = 18) -> dict[str, Any] | None:
    if not secid:
        return None
    resp = session.get(
        EASTMONEY_QUOTE_URL.format(secid=secid),
        headers={"Referer": "https://quote.eastmoney.com/"},
        timeout=timeout,
    )
    resp.raise_for_status()
    data = (resp.json() or {}).get("data")
    if not data:
        return None
    price = safe_float(data.get("f43"))
    if price is None or price <= 0:
        return None
    prev_close = safe_float(data.get("f60"))
    change = safe_float(data.get("f169"))
    change_pct = safe_float(data.get("f170"))
    if change is None and prev_close is not None:
        change = price - prev_close
    if change_pct is None:
        change_pct = pct_change(price, prev_close)
    total_cap = safe_float(data.get("f116"))
    raw_time = data.get("f86")
    as_of = None
    if raw_time:
        dt = parse_time_bj(raw_time)
        as_of = fmt_datetime(dt) if dt else None
    currency = "CNY" if market == "CN" else ("HKD" if market == "HK" else "USD")
    return {
        "name": clean_text(data.get("f58")),
        "code": str(data.get("f57") or ""),
        "price": round(price, 4),
        "prev_close": round_opt(prev_close, 4),
        "open": round_opt(safe_float(data.get("f46")), 4),
        "high": round_opt(safe_float(data.get("f44")), 4),
        "low": round_opt(safe_float(data.get("f45")), 4),
        "change": round_opt(change, 4),
        "change_pct": round_opt(change_pct, 2),
        "volume": safe_float(data.get("f47")),
        "volume_unit": "手" if market == "CN" else "股",
        "amount": round_opt(safe_float(data.get("f48")), 2),
        "turnover_pct": round_opt(safe_float(data.get("f168")), 2),
        "pe": round_opt(safe_float(data.get("f162")), 2) if safe_float(data.get("f162")) else None,
        "pb": round_opt(safe_float(data.get("f167")), 2) if safe_float(data.get("f167")) else None,
        "market_cap": round_opt(total_cap, 0) if total_cap else None,
        "currency": currency,
        "as_of": as_of,
        "source": "东方财富行情",
        "source_url": f"https://quote.eastmoney.com/{secid}.html",
    }


def fetch_yahoo_quote(session, yahoo_symbol: str, market: str, timeout: float = 18) -> dict[str, Any] | None:
    if not yahoo_symbol:
        return None
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urlquote(yahoo_symbol)}?range=5d&interval=1d"
    resp = session.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=timeout)
    resp.raise_for_status()
    result = ((resp.json() or {}).get("chart") or {}).get("result") or []
    if not result:
        return None
    meta = result[0].get("meta") or {}
    price = safe_float(meta.get("regularMarketPrice"))
    prev_close = safe_float(meta.get("chartPreviousClose") or meta.get("previousClose"))
    if price is None or price <= 0:
        return None
    ts = meta.get("regularMarketTime")
    as_of = fmt_datetime(parse_time_bj(ts)) if ts else None
    currency = meta.get("currency") or ("CNY" if market == "CN" else ("HKD" if market == "HK" else "USD"))
    return {
        "name": meta.get("shortName") or meta.get("longName") or yahoo_symbol,
        "code": yahoo_symbol,
        "price": round(price, 4),
        "prev_close": round_opt(prev_close, 4),
        "open": round_opt(safe_float(meta.get("regularMarketOpen")), 4),
        "high": round_opt(safe_float(meta.get("regularMarketDayHigh")), 4),
        "low": round_opt(safe_float(meta.get("regularMarketDayLow")), 4),
        "change": round_opt(safe_float(meta.get("regularMarketChange")), 4),
        "change_pct": round_opt(safe_float(meta.get("regularMarketChangePercent")), 2),
        "volume": safe_float(meta.get("regularMarketVolume")),
        "volume_unit": "股",
        "amount": None,
        "turnover_pct": None,
        "pe": None,
        "pb": None,
        "market_cap": None,
        "currency": currency,
        "as_of": as_of,
        "source": "Yahoo Finance",
        "source_url": f"https://finance.yahoo.com/quote/{urlquote(yahoo_symbol)}/",
    }


def _parse_tencent_kline_payload(payload: dict[str, Any], count: int) -> list[dict[str, Any]]:
    data = payload.get("data")
    if isinstance(data, list) and data:
        data = data[0]
    if not isinstance(data, dict):
        return []
    node = data
    if not any(k in node for k in ("qfqday", "day", "hfqday")):
        # Sometimes the mapping is nested under the requested symbol.
        for value in data.values():
            if isinstance(value, dict) and any(k in value for k in ("qfqday", "day", "hfqday")):
                node = value
                break
    rows = node.get("qfqday") or node.get("day") or node.get("hfqday") or []
    parsed: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        date = str(row[0])[:10]
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date):
            continue
        open_p, close_p, high_p, low_p = (safe_float(row[i]) for i in (1, 2, 3, 4))
        if close_p is None:
            continue
        parsed.append(
            {
                "date": date,
                "open": round_opt(open_p, 4),
                "close": round_opt(close_p, 4),
                "high": round_opt(high_p, 4),
                "low": round_opt(low_p, 4),
                "volume": safe_float(row[5]) if len(row) > 5 else None,
            }
        )
    return parsed[-count:]


def fetch_tencent_kline(session, provider_key: str, count: int = 65, timeout: float = 18) -> list[dict[str, Any]]:
    resp = session.get(
        TENCENT_KLINE_URL.format(key=provider_key, count=count),
        headers={"Referer": "https://gu.qq.com/"},
        timeout=timeout,
    )
    resp.raise_for_status()
    payload = resp.json()
    data = payload.get("data")
    if isinstance(data, dict) and provider_key in data:
        payload = {"data": {provider_key: data[provider_key]}}
    rows = _parse_tencent_kline_payload(payload, count)
    if not rows:
        raise QuoteError(f"腾讯历史行情无数据: {provider_key}")
    return rows


def fetch_eastmoney_kline(session, secid: str, count: int = 65, timeout: float = 18) -> list[dict[str, Any]]:
    if not secid:
        raise QuoteError("缺少东方财富 secid")
    resp = session.get(
        EASTMONEY_KLINE_URL.format(secid=secid, count=count),
        headers={"Referer": "https://quote.eastmoney.com/"},
        timeout=timeout,
    )
    resp.raise_for_status()
    data = (resp.json() or {}).get("data") or {}
    rows: list[dict[str, Any]] = []
    for line in data.get("klines") or []:
        parts = str(line).split(",")
        if len(parts) < 6:
            continue
        rows.append(
            {
                "date": parts[0],
                "open": round_opt(safe_float(parts[1]), 4),
                "close": round_opt(safe_float(parts[2]), 4),
                "high": round_opt(safe_float(parts[3]), 4),
                "low": round_opt(safe_float(parts[4]), 4),
                "volume": safe_float(parts[5]),
            }
        )
    rows = rows[-count:]
    if not rows:
        raise QuoteError(f"东方财富历史行情无数据: {secid}")
    return rows


def fetch_yahoo_kline(session, yahoo_symbol: str, count: int = 65, timeout: float = 18) -> list[dict[str, Any]]:
    resp = session.get(
        YAHOO_CHART_URL.format(symbol=urlquote(yahoo_symbol)),
        headers={"User-Agent": "Mozilla/5.0"},
        timeout=timeout,
    )
    resp.raise_for_status()
    result = ((resp.json() or {}).get("chart") or {}).get("result") or []
    if not result:
        raise QuoteError(f"Yahoo 历史行情无数据: {yahoo_symbol}")
    node = result[0]
    timestamps = node.get("timestamp") or []
    quote_node = ((node.get("indicators") or {}).get("quote") or [{}])[0]
    opens, closes = quote_node.get("open") or [], quote_node.get("close") or []
    highs, lows, volumes = quote_node.get("high") or [], quote_node.get("low") or [], quote_node.get("volume") or []
    rows: list[dict[str, Any]] = []
    for idx, ts in enumerate(timestamps):
        close = safe_float(closes[idx]) if idx < len(closes) else None
        if close is None:
            continue
        dt = parse_time_bj(ts)
        if not dt:
            continue
        rows.append(
            {
                "date": dt.strftime("%Y-%m-%d"),
                "open": round_opt(safe_float(opens[idx]) if idx < len(opens) else None, 4),
                "close": round_opt(close, 4),
                "high": round_opt(safe_float(highs[idx]) if idx < len(highs) else None, 4),
                "low": round_opt(safe_float(lows[idx]) if idx < len(lows) else None, 4),
                "volume": safe_float(volumes[idx]) if idx < len(volumes) else None,
            }
        )
    rows = rows[-count:]
    if not rows:
        raise QuoteError(f"Yahoo 历史行情解析为空: {yahoo_symbol}")
    return rows


def fetch_quote_with_fallback(session, stock: dict[str, Any], timeout: float = 18, batch: dict[str, Any] | None = None) -> tuple[dict[str, Any] | None, list[str]]:
    """Return (quote, errors). Caller decides whether to reuse previous data."""
    ids = market_symbols(stock)
    errors: list[str] = []
    if batch and ids.get("tencent") in batch:
        return batch[ids["tencent"]], errors
    attempts: list[tuple[str, Any]] = []
    if ids.get("tencent"):
        attempts.append(("腾讯行情", lambda: fetch_tencent_quotes(session, [ids], timeout).get(ids["tencent"])))
    if ids.get("eastmoney"):
        attempts.append(("东方财富行情", lambda: fetch_eastmoney_quote(session, ids["eastmoney"], ids["market"], timeout)))
    if ids.get("yahoo"):
        attempts.append(("Yahoo Finance", lambda: fetch_yahoo_quote(session, ids["yahoo"], ids["market"], timeout)))
    for label, func in attempts:
        try:
            quote = func()
            if quote:
                return quote, errors
            errors.append(f"{label}未返回数据")
        except Exception as exc:  # noqa: BLE001 - provider fallback boundary
            errors.append(f"{label}: {type(exc).__name__}: {str(exc)[:80]}")
    return None, errors


def fetch_history_with_fallback(session, stock: dict[str, Any], count: int = 65, timeout: float = 18) -> tuple[list[dict[str, Any]], str | None, list[str]]:
    ids = market_symbols(stock)
    errors: list[str] = []
    attempts: list[tuple[str, Any]] = []
    if ids.get("tencent"):
        attempts.append(("腾讯行情", lambda: fetch_tencent_kline(session, ids["tencent"], count, timeout)))
    if ids.get("eastmoney"):
        attempts.append(("东方财富行情", lambda: fetch_eastmoney_kline(session, ids["eastmoney"], count, timeout)))
    if ids.get("yahoo"):
        attempts.append(("Yahoo Finance", lambda: fetch_yahoo_kline(session, ids["yahoo"], count, timeout)))
    for label, func in attempts:
        try:
            rows = func()
            if rows:
                return rows, label, errors
            errors.append(f"{label}历史行情为空")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{label}: {type(exc).__name__}: {str(exc)[:80]}")
    return [], None, errors