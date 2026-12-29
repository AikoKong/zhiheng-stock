"""Shared helpers for the Zhiheng personal stock dashboard."""
from __future__ import annotations

import hashlib
import html
import json
import math
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from zoneinfo import ZoneInfo

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

TZ = ZoneInfo("Asia/Shanghai")
UTC = timezone.utc

DEFAULT_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
BOT_UA = "ZhihengStockDashboard/1.0 (+personal non-commercial project)"


def now_bj() -> datetime:
    return datetime.now(TZ)


def now_iso() -> str:
    return now_bj().isoformat(timespec="seconds")


def make_session(user_agent: str = DEFAULT_UA) -> requests.Session:
    """HTTP session with conservative retries for flaky public endpoints."""
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": user_agent,
            "Accept": "*/*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
            "Connection": "keep-alive",
        }
    )
    retry = Retry(
        total=2,
        connect=2,
        read=2,
        backoff_factor=0.7,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset(["GET", "POST"]),
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=8, pool_maxsize=8)
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return session


def response_text(resp: requests.Response, encoding: str | None = None) -> str:
    """Decode a response without producing mojibake on Chinese sites."""
    if encoding:
        return resp.content.decode(encoding, errors="replace")
    declared = (resp.encoding or "").lower()
    if declared and declared not in ("iso-8859-1", "latin-1"):
        return resp.text
    match = re.search(r"charset\s*=\s*[\"']?([\w-]+)", resp.headers.get("content-type", ""), re.I)
    if match:
        try:
            return resp.content.decode(match.group(1), errors="replace")
        except LookupError:
            pass
    for candidate in ("utf-8", "gb18030"):
        try:
            text = resp.content.decode(candidate)
            if candidate == "utf-8" or "\ufffd" not in text[:2000]:
                return text
        except UnicodeDecodeError:
            continue
    return resp.content.decode("utf-8", errors="replace")


def clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = html.unescape(str(value))
    text = re.sub(r"<br\s*/?>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = text.replace("\u3000", " ").replace("\xa0", " ")
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def truncate(text: str, limit: int = 160) -> str:
    text = clean_text(text)
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 1)].rstrip("，,。.;；、 ") + "…"


def safe_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
        return number if math.isfinite(number) else None
    text = str(value).strip().replace(",", "").replace("%", "")
    if not text or text in ("-", "--", "—"):
        return None
    try:
        number = float(text)
        return number if math.isfinite(number) else None
    except ValueError:
        return None


def safe_int(value: Any) -> int | None:
    number = safe_float(value)
    return int(number) if number is not None else None


def parse_time_bj(value: Any) -> datetime | None:
    """Parse common Chinese/API time formats into Asia/Shanghai aware datetime."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(TZ) if value.tzinfo else value.replace(tzinfo=TZ)
    if isinstance(value, (int, float)):
        seconds = float(value)
        if seconds > 1e11:  # milliseconds
            seconds /= 1000.0
        try:
            return datetime.fromtimestamp(seconds, tz=TZ)
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if not text:
        return None
    text = text.replace("年", "-").replace("月", "-").replace("日", " ").replace("/", "-").replace(".", "-")
    text = re.sub(r"\s+", " ", text).strip()
    patterns = (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
        "%Y%m%d%H%M%S",
        "%Y%m%d",
        "%Y-%m-%dT%H:%M:%S%z",
        "%Y-%m-%dT%H:%M:%S",
    )
    for pattern in patterns:
        try:
            dt = datetime.strptime(text, pattern)
            return dt.astimezone(TZ) if dt.tzinfo else dt.replace(tzinfo=TZ)
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return dt.astimezone(TZ) if dt.tzinfo else dt.replace(tzinfo=TZ)
    except ValueError:
        return None


def fmt_datetime(dt: datetime | None) -> str | None:
    if not dt:
        return None
    return dt.astimezone(TZ).isoformat(timespec="seconds")


def fmt_minute(dt: datetime | None) -> str | None:
    if not dt:
        return None
    return dt.astimezone(TZ).strftime("%Y-%m-%d %H:%M")


def fmt_date(dt: datetime | None) -> str | None:
    if not dt:
        return None
    return dt.astimezone(TZ).strftime("%Y-%m-%d")


def is_within_days(dt: datetime | None, days: int, now: datetime | None = None) -> bool:
    if not dt:
        return False
    now = now or now_bj()
    if dt > now + timedelta(days=1):
        return False
    return dt >= now - timedelta(days=days)


# ---------------------------------------------------------------------------
# URL / title normalisation and similarity
# ---------------------------------------------------------------------------
_TRACKING_PARAMS = {
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "spm", "from", "source", "ref", "share_token", "wxshare_count", "scene",
}


def canonical_url(url: str) -> str:
    if not url:
        return ""
    url = html.unescape(url.strip())
    try:
        parts = urlsplit(url)
    except ValueError:
        return url
    scheme = parts.scheme.lower()
    host = parts.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    query = [
        (k, v) for k, v in parse_qsl(parts.query, keep_blank_values=False)
        if k.lower() not in _TRACKING_PARAMS and not k.lower().startswith("utm_")
    ]
    path = re.sub(r"/+$", "", parts.path) or "/"
    return urlunsplit((scheme, host, path, urlencode(query), ""))


def normalize_title(title: str) -> str:
    text = clean_text(title).lower()
    text = re.sub(r"^[^：:]{2,10}[：:]\s*", "", text)  # media prefix like "贵州茅台："
    text = re.sub(r"[\s\u3000]+", "", text)
    text = re.sub(r"[“”‘’\"'《》【】\[\]（）()·—\-_,，。.!！?？:：;；/|]", "", text)
    return text


def _bigrams(text: str) -> set[str]:
    return {text[i : i + 2] for i in range(len(text) - 1)} if len(text) > 1 else {text}


def title_similarity(a: str, b: str) -> float:
    na, nb = normalize_title(a), normalize_title(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    ga, gb = _bigrams(na), _bigrams(nb)
    if not ga or not gb:
        return 0.0
    return len(ga & gb) / len(ga | gb)


def stable_id(*parts: Any, prefix: str = "n") -> str:
    raw = "|".join(str(p or "") for p in parts)
    return f"{prefix}_{hashlib.sha1(raw.encode('utf-8')).hexdigest()[:12]}"


def read_json(path: Path, default: Any = None) -> Any:
    try:
        with path.open("r", encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    tmp.replace(path)


def sleep_brief(seconds: float) -> None:
    if seconds > 0:
        time.sleep(seconds)


def market_symbols(stock: dict) -> dict[str, str]:
    """Return provider-specific identifiers derived from config."""
    market = stock.get("market", "CN").upper()
    symbol = str(stock.get("symbol", ""))
    result: dict[str, str] = {"market": market, "symbol": symbol}
    if market == "CN":
        exchange = str(stock.get("exchange") or ("SH" if symbol.startswith(("6", "9")) else "SZ")).upper()
        result["exchange"] = exchange
        result["tencent"] = ("sh" if exchange == "SH" else "sz") + symbol
        result["eastmoney"] = ("1." if exchange == "SH" else "0.") + symbol
        result["yahoo"] = symbol + (".SS" if exchange == "SH" else ".SZ")
    elif market == "HK":
        code = symbol.zfill(5)
        result["exchange"] = "HKEX"
        result["tencent"] = "hk" + code
        result["eastmoney"] = "116." + code
        result["yahoo"] = code.lstrip("0").zfill(4) + ".HK" if code.startswith("0") else code + ".HK"
    else:  # US
        ticker = symbol.upper()
        result["exchange"] = stock.get("exchange") or "US"
        result["tencent"] = "us" + ticker
        result["eastmoney"] = stock.get("eastmoney_secid") or ""
        result["yahoo"] = ticker
        result["sec_ticker"] = ticker
    return result


def pct_change(current: float | None, base: float | None) -> float | None:
    if current is None or base in (None, 0):
        return None
    return (current - base) / base * 100.0


def round_opt(value: float | None, digits: int = 2) -> float | None:
    return round(value, digits) if value is not None else None


def chunked(items: Iterable[Any], size: int) -> Iterable[list[Any]]:
    bucket: list[Any] = []
    for item in items:
        bucket.append(item)
        if len(bucket) == size:
            yield bucket
            bucket = []
    if bucket:
        yield bucket