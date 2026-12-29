"""Generate one standalone daily review PDF for every watched stock.

Each PDF is built strictly from the latest successful snapshot:
- live quote and 65-day price history;
- rule-based analysis (clearly separated from objective facts);
- latest announcements / news, each with source, time and clickable original link;
- curated, stable qualitative profile from config/stocks.json (industry position,
  global influence and growth space), labelled as background rather than today's news.
No market data, news or evidence is invented here.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)

from .utils import parse_time_bj

PAGE_W, PAGE_H = A4
MARGIN_X = 40
TOP_MARGIN = 82
BOTTOM_MARGIN = 46
CONTENT_W = PAGE_W - 2 * MARGIN_X

FONT = "ZhSans"
FONT_CANDIDATES = [
    ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0),
    ("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", 0),
    ("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf", None),
    ("/usr/share/fonts/truetype/arphic/uming.ttc", 0),
    ("C:/Windows/Fonts/msyh.ttc", 0),
    ("/System/Library/Fonts/PingFang.ttc", 0),
]

C_BG = HexColor("#fbfaf5")
C_CARD = HexColor("#ffffff")
C_INK = HexColor("#1f2a24")
C_SOFT = HexColor("#59675f")
C_MUTED = HexColor("#7d8881")
C_PINE = HexColor("#17545e")
C_PINE_DARK = HexColor("#103f46")
C_GOLD = HexColor("#b8863b")
C_LINE = HexColor("#ddd8c8")
C_LINE_SOFT = HexColor("#ece7d9")
C_PAPER = HexColor("#f7f5ee")
C_UP = HexColor("#b4462f")     # A-share convention: red = up / positive
C_DOWN = HexColor("#2f6b4f")   # green = down / negative
C_WARN = HexColor("#9a641d")
C_GREEN_BG = HexColor("#f2f7f3")
C_GOLD_BG = HexColor("#fbf6ea")
C_RED_BG = HexColor("#fbf1ed")
C_AMBER_BG = HexColor("#fff6e5")


def _register_font() -> None:
    if FONT in pdfmetrics.getRegisteredFontNames():
        return
    import os
    env_path = os.environ.get("ZHIHENG_PDF_FONT")
    candidates = ([ (env_path, None) ] if env_path else []) + FONT_CANDIDATES
    last_err = None
    for path, index in candidates:
        if not path or not Path(path).exists():
            continue
        try:
            font = TTFont(FONT, path, subfontIndex=index) if index is not None else TTFont(FONT, path)
            pdfmetrics.registerFont(font)
            pdfmetrics.registerFontFamily(FONT, normal=FONT, bold=FONT, italic=FONT, boldItalic=FONT)
            return
        except Exception as exc:  # noqa: BLE001
            last_err = exc
    raise RuntimeError(
        "未找到可用的中文字体。请在系统中安装 fonts-wqy-zenhei（Linux），"
        f"或通过环境变量 ZHIHENG_PDF_FONT 指定 .ttf/.ttc 字体路径。最后一个错误：{last_err}"
    )


def _styles() -> dict[str, ParagraphStyle]:
    base = dict(fontName=FONT, textColor=C_INK, wordWrap="CJK", allowWidows=0, allowOrphans=0)

    def make(name: str, **kw: Any) -> ParagraphStyle:
        data = dict(base)
        data.update(kw)
        return ParagraphStyle(name, **data)

    return {
        "kicker": make("kicker", fontSize=7.8, leading=11, textColor=C_GOLD, spaceAfter=2),
        "h1": make("h1", fontSize=25, leading=31, textColor=C_PINE, spaceAfter=2),
        "sub": make("sub", fontSize=9.2, leading=13, textColor=C_SOFT),
        "h2": make("h2", fontSize=13.2, leading=17, textColor=C_PINE),
        "note": make("note", fontSize=7.8, leading=11, textColor=C_MUTED, alignment=2),
        "body": make("body", fontSize=9.9, leading=15.8, spaceAfter=4),
        "body_small": make("body_small", fontSize=9.0, leading=14.3, spaceAfter=3),
        "small": make("small", fontSize=8.0, leading=11.8, textColor=C_SOFT),
        "muted": make("muted", fontSize=8.0, leading=12, textColor=C_MUTED),
        "label": make("label", fontSize=8.0, leading=10.5, textColor=C_MUTED),
        "metric": make("metric", fontSize=12.0, leading=15.5, textColor=C_INK),
        "quote_label": make("quote_label", fontSize=8.2, leading=11, textColor=C_MUTED),
        "price": make("price", fontSize=30, leading=34, textColor=C_PINE),
        "change": make("change", fontSize=13.5, leading=18, alignment=2),
        "change_sub": make("change_sub", fontSize=8.0, leading=11.5, textColor=C_MUTED, alignment=2),
        "tag": make("tag", fontSize=9.0, leading=13, textColor=C_PINE),
        "box_title": make("box_title", fontSize=11.2, leading=15, textColor=C_PINE, spaceAfter=3),
        "profile_title": make("profile_title", fontSize=9.6, leading=13.5, textColor=C_PINE, spaceAfter=4),
        "profile_body": make("profile_body", fontSize=8.6, leading=14.0, textColor=C_INK),
        "factor_title": make("factor_title", fontSize=9.4, leading=13.4, textColor=C_INK),
        "factor_meta": make("factor_meta", fontSize=7.8, leading=11.2, textColor=C_MUTED),
        "factor_rule": make("factor_rule", fontSize=8.4, leading=12.4, textColor=C_SOFT),
        "news_title": make("news_title", fontSize=9.2, leading=13.2, textColor=C_INK),
        "news_meta": make("news_meta", fontSize=7.8, leading=11, textColor=C_MUTED),
    }

def _num(value: Any) -> float | None:
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _price_digits(stock: dict[str, Any]) -> int:
    if stock.get("asset_type") == "etf" or stock.get("market") == "HK":
        return 3
    return 2


def fmt_price(value: Any, stock: dict[str, Any]) -> str:
    v = _num(value)
    if v is None:
        return "—"
    return f"{v:,.{_price_digits(stock)}f}"


def fmt_pct(value: Any, signed: bool = True) -> str:
    v = _num(value)
    if v is None:
        return "—"
    return f"{v:+.2f}%" if signed else f"{v:.2f}%"


def fmt_plain(value: Any, digits: int = 2) -> str:
    v = _num(value)
    if v is None:
        return "—"
    return f"{v:,.{digits}f}"


def currency_label(stock: dict[str, Any]) -> str:
    return {"HKD": "港元", "CNY": "元", "USD": "美元"}.get(str(stock.get("currency") or ""), "")


def market_label(stock: dict[str, Any]) -> str:
    if stock.get("asset_type") == "etf":
        return "A股ETF"
    return {"HK": "港股", "CN": "A股", "US": "美股"}.get(str(stock.get("market") or ""), str(stock.get("market") or "—"))


def fmt_big(value: Any) -> str:
    v = _num(value)
    if v is None:
        return "—"
    av = abs(v)
    if av >= 1e8:
        return f"{v / 1e8:,.2f}亿"
    if av >= 1e4:
        return f"{v / 1e4:,.2f}万"
    return f"{v:,.0f}"


def fmt_volume(quote: dict[str, Any]) -> str:
    v = _num(quote.get("volume"))
    if v is None:
        return "—"
    unit = quote.get("volume_unit") or "股"
    av = abs(v)
    if av >= 1e8:
        return f"{v / 1e8:,.2f}亿{unit}"
    if av >= 1e4:
        return f"{v / 1e4:,.2f}万{unit}"
    return f"{v:,.0f}{unit}"


def _dir_color(pct: Any) -> HexColor:
    v = _num(pct)
    if v is None or abs(v) < 1e-9:
        return C_SOFT
    return C_UP if v > 0 else C_DOWN


def _dir_class(pct: Any) -> str:
    v = _num(pct)
    if v is None or abs(v) < 1e-9:
        return "flat"
    return "up" if v > 0 else "down"


def _short_date(value: Any, with_time: bool = False) -> str:
    dt = parse_time_bj(value)
    if not dt:
        return "日期未标注"
    return dt.strftime("%Y-%m-%d %H:%M" if with_time else "%Y-%m-%d")


def _short_md(value: Any) -> str:
    dt = parse_time_bj(value)
    return dt.strftime("%m-%d") if dt else "日期未标注"


def _safe_url(url: Any) -> str:
    url = str(url or "").strip()
    if url.startswith("http://") or url.startswith("https://"):
        return url
    return ""


def _link(url: Any, label: str = "查看原文") -> str:
    safe = _safe_url(url)
    if not safe:
        return ""
    return f'<link href="{escape(safe, {chr(34): "&quot;"})}" color="#17545e"><u>{escape(label)}</u></link>'


def _mean(values: Iterable[float]) -> float | None:
    vals = list(values)
    return sum(vals) / len(vals) if vals else None


def _pct_change(current: float | None, past: float | None) -> float | None:
    if current is None or past is None or past == 0:
        return None
    return (current / past - 1.0) * 100.0


@dataclass
class Level:
    value: float | None
    label: str
    note: str


def build_technicals(stock: dict[str, Any]) -> dict[str, Any]:
    """Compute factual technical reference levels from the fetched history."""
    quote = stock.get("quote") or {}
    history = [h for h in (stock.get("history") or []) if _num(h.get("close")) is not None]
    closes = [_num(h.get("close")) for h in history]
    price = _num(quote.get("price"))
    if price is None and closes:
        price = closes[-1]

    def ma(period: int) -> float | None:
        vals = [c for c in closes[-period:] if c is not None]
        return sum(vals) / len(vals) if len(vals) >= min(period, 5) and len(vals) == period else None

    mas = {p: ma(p) for p in (5, 10, 20, 60)}
    lows = [_num(h.get("low")) for h in history]
    highs = [_num(h.get("high")) for h in history]
    low20_row = min(last_n(history, 20), key=lambda h: _num(h.get("low")) or 0, default=None) if history else None
    high20_row = max(last_n(history, 20), key=lambda h: _num(h.get("high")) or 0, default=None) if history else None
    low60_row = min(last_n(history, 60), key=lambda h: _num(h.get("low")) or 0, default=None) if history else None
    high60_row = max(last_n(history, 60), key=lambda h: _num(h.get("high")) or 0, default=None) if history else None
    low20 = _num(low20_row.get("low")) if low20_row else None
    high20 = _num(high20_row.get("high")) if high20_row else None
    low60 = _num(low60_row.get("low")) if low60_row else None
    high60 = _num(high60_row.get("high")) if high60_row else None

    supports: list[Level] = []
    resistances: list[Level] = []
    if price is not None:
        for period, val in mas.items():
            if val is None:
                continue
            lvl = Level(val, f"{period}日均线", "均线参考")
            if val < price * 0.999:
                supports.append(lvl)
            elif val > price * 1.001:
                resistances.append(lvl)
        if low20 is not None:
            row = low20_row or {}
            supports.append(Level(low20, f"近20日低点（{_short_md(_as_dt(row))}）", "区间低点"))
        if low60 is not None and (low20 is None or low60 < low20 * 0.997):
            row = low60_row or {}
            supports.append(Level(low60, f"近60日低点（{_short_md(_as_dt(row))}）", "区间低点"))
        if high20 is not None:
            row = high20_row or {}
            resistances.append(Level(high20, f"近20日高点（{_short_md(_as_dt(row))}）", "区间高点"))
        if high60 is not None and (high20 is None or high60 > high20 * 1.003):
            row = high60_row or {}
            resistances.append(Level(high60, f"近60日高点（{_short_md(_as_dt(row))}）", "区间高点"))

    supports = _dedupe_levels(supports, reverse=True)[:3]
    resistances = _dedupe_levels(resistances, reverse=False)[:3]
    if not supports:
        supports = [Level(None, "暂无历史参考位", "现价处于近60日区间低位")]
    if not resistances:
        resistances = [Level(None, "上方暂无历史压力位", "现价处于近60日区间高位")]

    pctile = None
    if price is not None and low60 is not None and high60 is not None and high60 > low60:
        pctile = max(0.0, min(100.0, (price - low60) / (high60 - low60) * 100.0))

    above = [f"{p}日" for p, v in mas.items() if price is not None and v is not None and price >= v]
    below = [f"{p}日" for p, v in mas.items() if price is not None and v is not None and price < v]

    prev_vols = [_num(h.get("volume")) for h in history[:-1][-5:] if _num(h.get("volume")) is not None]
    avg_prev_vol = _mean(prev_vols) if prev_vols else None
    qvol = _num(quote.get("volume"))
    volume_ratio = (qvol / avg_prev_vol) if qvol is not None and avg_prev_vol else None

    chg_5 = _pct_change(price, closes[-6] if len(closes) >= 6 else None)
    chg_20 = _pct_change(price, closes[-21] if len(closes) >= 21 else None)
    chg_60 = _pct_change(price, closes[-61] if len(closes) >= 61 else (closes[0] if closes else None))

    return {
        "price": price,
        "mas": mas,
        "low20": low20, "high20": high20, "low60": low60, "high60": high60,
        "low20_row": low20_row, "high20_row": high20_row,
        "low60_row": low60_row, "high60_row": high60_row,
        "supports": supports, "resistances": resistances,
        "pctile": pctile,
        "above_ma": above, "below_ma": below,
        "volume_ratio": volume_ratio,
        "chg_5": chg_5, "chg_20": chg_20, "chg_60": chg_60,
        "history_len": len(history),
    }


def last_n(seq: list[Any], n: int) -> list[Any]:
    return seq[-n:] if n > 0 else []


def _as_dt(row: dict[str, Any]) -> str | None:
    date = row.get("date")
    return f"{date}T00:00:00+08:00" if date else None


def _dedupe_levels(levels: list[Level], reverse: bool) -> list[Level]:
    ordered = sorted(levels, key=lambda x: x.value if x.value is not None else 0, reverse=reverse)
    result: list[Level] = []
    for lvl in ordered:
        if lvl.value is None:
            continue
        if any(abs(lvl.value - existing.value) / max(existing.value or 1, 1e-9) < 0.006 for existing in result if existing.value):
            continue
        result.append(lvl)
    return result


def _top_keywords(stock: dict[str, Any], config_stock: dict[str, Any]) -> list[str]:
    tags: list[str] = []
    review = config_stock.get("review") or {}
    for tag in review.get("tags") or []:
        if tag and tag not in tags:
            tags.append(str(tag))
    # Add up to two current rule-matched themes so the tags reflect today's data.
    matched: list[str] = []
    for item in stock.get("items") or []:
        if item.get("bias") not in ("positive", "negative"):
            continue
        for kw in item.get("matched_keywords") or []:
            if kw and kw not in tags and kw not in matched:
                matched.append(str(kw))
        if len(matched) >= 2:
            break
    for kw in matched[:2]:
        tags.append(kw)
    if not tags:
        tags.append(stock.get("industry") or "自选股")
    return tags[:5]


def _build_conclusion(stock: dict[str, Any], tech: dict[str, Any], styles: dict[str, ParagraphStyle]) -> str:
    analysis = stock.get("analysis") or {}
    stance = analysis.get("stance") or "中性"
    summary = analysis.get("summary") or "暂无规则分析结果。"
    price = tech.get("price")
    pctile = tech.get("pctile")
    parts: list[str] = [escape(str(summary))]
    if price is not None and pctile is not None:
        pos = f"现价 {fmt_price(price, stock)}，处于近60个交易日区间的 {pctile:.0f}% 分位"
        ma_bits = []
        if tech.get("above_ma"):
            ma_bits.append("站上" + "、".join(tech["above_ma"]) + "均线")
        if tech.get("below_ma"):
            ma_bits.append("低于" + "、".join(tech["below_ma"]) + "均线")
        if ma_bits:
            pos += "；" + "，".join(ma_bits)
        parts.append(escape(pos + "。"))
    return f'<font color="#17545e"><b>规则观点：{escape(str(stance))}</b></font>　' + " ".join(parts)


def _build_position_text(stock: dict[str, Any], tech: dict[str, Any]) -> str:
    quote = stock.get("quote") or {}
    price = tech.get("price")
    if price is None:
        return "本次未取得有效行情，暂无法计算位置与量能。"
    bits: list[str] = []
    if tech.get("pctile") is not None and tech.get("low60") is not None and tech.get("high60") is not None:
        bits.append(
            f"现价位于近60个交易日区间 {fmt_price(tech['low60'], stock)}–{fmt_price(tech['high60'], stock)} 的 "
            f"{tech['pctile']:.0f}% 分位"
        )
    ma_bits = []
    for period in (5, 10, 20, 60):
        val = tech.get("mas", {}).get(period)
        if val is not None:
            ma_bits.append(f"{period}日均线 {fmt_price(val, stock)}")
    if ma_bits:
        trend = []
        if tech.get("above_ma"):
            trend.append("站上 " + "、".join(tech["above_ma"]) + "均线")
        if tech.get("below_ma"):
            trend.append("低于 " + "、".join(tech["below_ma"]) + "均线")
        bits.append("，".join(trend) + "（" + "，".join(ma_bits) + "）" if trend else "，".join(ma_bits))
    chg_bits = []
    for label, key in (("近5日", "chg_5"), ("近20日", "chg_20"), ("近60日", "chg_60")):
        v = tech.get(key)
        if v is not None:
            chg_bits.append(f"{label} {fmt_pct(v)}")
    if chg_bits:
        bits.append("区间涨跌：" + "；".join(chg_bits))
    vol_unit = quote.get("volume_unit") or "股"
    vol_text = f"今日成交量 {fmt_volume(quote)}"
    if quote.get("amount") is not None:
        vol_text += f"、成交额 {fmt_big(quote.get('amount'))}{currency_label(stock)}"
    ratio = tech.get("volume_ratio")
    if ratio is not None:
        if ratio >= 1.05:
            vol_text += f"，约为前5日均量的 {ratio:.2f} 倍（放量）"
        elif ratio <= 0.95:
            vol_text += f"，约为前5日均量的 {ratio:.2f} 倍（缩量）"
        else:
            vol_text += f"，与前5日均量基本持平（{ratio:.2f} 倍）"
    if quote.get("turnover_pct") is not None:
        vol_text += f"，换手率 {fmt_pct(quote.get('turnover_pct'), signed=False)}"
    bits.append(vol_text)
    return "；".join(bits) + "。"


def _build_operation_text(stock: dict[str, Any], tech: dict[str, Any]) -> str:
    supports = [x for x in tech.get("supports") or [] if x.value is not None]
    resistances = [x for x in tech.get("resistances") or [] if x.value is not None]
    s = fmt_price(supports[0].value, stock) if supports else "—"
    r = fmt_price(resistances[0].value, stock) if resistances else "—"
    s_note = f"（{supports[0].label}）" if supports else ""
    r_note = f"（{resistances[0].label}）" if resistances else ""
    role = stock.get("role_label") or "自选"
    return (
        f"观察思路（{escape(str(role))}，仅供跟踪记录，不构成具体买卖指令）：下方先看 {escape(s)} 附近支撑{s_note}，"
        f"上方先看 {escape(r)} 附近压力{r_note}。若回踩支撑附近缩量企稳，说明抛压相对有限；若放量突破压力，"
        "趋势有望进一步转强；若有效跌破支撑，则需重新评估短线结构。实际决策还需结合公告原文、仓位承受能力和个人风险偏好。"
    )


def _valuation_text(stock: dict[str, Any], styles: dict[str, ParagraphStyle]) -> list[str]:
    q = stock.get("quote") or {}
    pieces = []
    if q.get("market_cap") is not None:
        pieces.append(f"总市值 {fmt_big(q.get('market_cap'))}{currency_label(stock)}")
    pe = _num(q.get("pe"))
    pieces.append(f"市盈率(PE) {'—' if pe is None else fmt_plain(pe, 2)}")
    pb = _num(q.get("pb"))
    pieces.append(f"市净率(PB) {'—' if pb is None else fmt_plain(pb, 2)}")
    if q.get("turnover_pct") is not None:
        pieces.append(f"换手率 {fmt_pct(q.get('turnover_pct'), signed=False)}")
    pieces.append(f"行情来源：{escape(str(q.get('source') or '—'))}")
    if q.get("as_of"):
        pieces.append(f"行情时间：{escape(_short_date(q.get('as_of'), with_time=True))}")
    return pieces


def _factor_rows(factors: list[dict[str, Any]], color: HexColor, limit: int) -> list[list[Any]]:
    rows: list[list[Any]] = []
    for factor in factors[:limit]:
        strength = factor.get("strength") or "一般"
        basis = (factor.get("basis") or [None])[0]
        rule_text = escape(str(factor.get("text") or ""))
        if basis:
            title = escape(str(basis.get("title") or "未命名资料"))
            source = escape(str(basis.get("source") or "来源未标注"))
            date = escape(_short_date(basis.get("published_at")))
            url = _safe_url(basis.get("url"))
            link = _link(url, "查看原文 ↗")
            link_html = f'　{link}' if link else ""
            main = f'<b>{title}</b><br/><font size="7.8" color="#7d8881">{source} · {date}</font>{link_html}'
            rows.append([
                Paragraph(f'<font color="{color.hexval()}"><b>{escape(str(strength))}</b></font>', _styles()["small"]),
                [Paragraph(main, _styles()["factor_title"]), Paragraph("规则归纳：" + rule_text, _styles()["factor_rule"])],
            ])
        else:
            rows.append([
                Paragraph(f'<font color="{color.hexval()}"><b>{escape(str(strength))}</b></font>', _styles()["small"]),
                Paragraph("规则归纳：" + rule_text, _styles()["factor_rule"]),
            ])
    return rows


def _table_rows_to_flowable(rows: list[list[Any]], col_widths: list[float], header_color: HexColor | None = None) -> Table:
    style_cmds = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LINEBELOW", (0, 0), (-1, -1), 0.45, C_LINE_SOFT),
    ]
    if header_color:
        style_cmds += [
            ("BACKGROUND", (0, 0), (-1, 0), C_PAPER),
            ("TEXTCOLOR", (0, 0), (-1, 0), header_color),
        ]
    table = Table(rows, colWidths=col_widths, repeatRows=0)
    table.setStyle(TableStyle(style_cmds))
    return table


def _p(text: str, style: ParagraphStyle) -> Paragraph:
    return Paragraph(text, style)


def _boxed(flowables: list[Any], bg: HexColor = C_CARD, border: HexColor = C_LINE, pad: float = 11) -> Table:
    rows = [[f] for f in flowables]
    tbl = Table(rows, colWidths=[CONTENT_W])
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("BOX", (0, 0), (-1, -1), 0.8, border),
        ("LEFTPADDING", (0, 0), (-1, -1), pad),
        ("RIGHTPADDING", (0, 0), (-1, -1), pad),
        ("TOPPADDING", (0, 0), (-1, -1), 2.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5),
        ("TOPPADDING", (0, 0), (-1, 0), pad - 2),
        ("BOTTOMPADDING", (0, -1), (-1, -1), pad - 2),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return tbl


def _section_header(title: str, note: str, styles: dict[str, ParagraphStyle]) -> Table:
    tbl = Table([[Paragraph(escape(title), styles["h2"]), Paragraph(escape(note), styles["note"])]],
                colWidths=[CONTENT_W * 0.58, CONTENT_W * 0.42])
    tbl.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("LINEBELOW", (0, 0), (-1, -1), 0.7, C_PINE),
    ]))
    return tbl


def generate_review_pdf(
    snapshot: dict[str, Any],
    stock: dict[str, Any],
    config_stock: dict[str, Any],
    out_path: Path,
) -> Path:
    """Render one stock's daily review PDF and return its path."""
    _register_font()
    st = _styles()
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    name = str(stock.get("name") or "")
    symbol = str(stock.get("symbol") or "")
    quote = stock.get("quote") or {}
    tech = build_technicals(stock)
    role_label = stock.get("role_label") or ("持仓" if stock.get("role") == "holding" else "择机跟踪")
    industry = stock.get("industry") or ""
    report_date_label = snapshot.get("report_date_label") or snapshot.get("report_date") or ""
    slot = snapshot.get("slot") or ""
    generated_label = snapshot.get("generated_label") or ""
    analysis = stock.get("analysis") or {}
    stale_flags = (
        bool(quote.get("stale"))
        or any(bool(stock.get(k)) for k in ("history_stale", "filings_stale", "news_stale"))
        or (bool(stock.get("official_stale")) and not stock.get("official_note"))
    )
    run_partial = (snapshot.get("run") or {}).get("status") == "partial"

    def on_page(canvas, doc):
        canvas.saveState()
        canvas.setFillColor(C_BG)
        canvas.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)
        # Header band
        canvas.setFillColor(C_PINE_DARK)
        canvas.rect(0, PAGE_H - 56, PAGE_W, 56, fill=1, stroke=0)
        canvas.setFillColor(C_GOLD)
        canvas.rect(0, PAGE_H - 58, PAGE_W, 2, fill=1, stroke=0)
        canvas.setFillColor(HexColor("#fffdf7"))
        canvas.setFont(FONT, 12.2)
        canvas.drawString(MARGIN_X, PAGE_H - 26, "瞰·清 · 自选股每日复盘")
        canvas.setFillColor(HexColor("#c8dbd6"))
        canvas.setFont(FONT, 7.2)
        canvas.drawString(MARGIN_X, PAGE_H - 42, "DAILY STOCK REVIEW  ·  单只标的独立复盘")
        canvas.setFillColor(HexColor("#fffdf7"))
        canvas.setFont(FONT, 9.6)
        canvas.drawRightString(PAGE_W - MARGIN_X, PAGE_H - 25, f"{name}（{symbol}） · {role_label}")
        canvas.setFillColor(HexColor("#c8dbd6"))
        canvas.setFont(FONT, 7.8)
        canvas.drawRightString(PAGE_W - MARGIN_X, PAGE_H - 42, f"{report_date_label} · {slot}")
        # Footer
        canvas.setStrokeColor(C_LINE)
        canvas.setLineWidth(0.5)
        canvas.line(MARGIN_X, 33, PAGE_W - MARGIN_X, 33)
        canvas.setFillColor(C_MUTED)
        canvas.setFont(FONT, 7.2)
        canvas.drawString(MARGIN_X, 21, f"数据生成：{generated_label}（北京时间） · 信息整理，不构成投资建议")
        canvas.drawRightString(PAGE_W - MARGIN_X, 21, f"第 {doc.page} 页")
        if doc.page == 1:
            try:
                canvas.setTitle(f"{name}（{symbol}）每日复盘 · {snapshot.get('report_date', '')}")
                canvas.setAuthor("瞰·清 · 自选股资讯台")
                canvas.setSubject("公开信息整理与规则化归纳，不构成投资建议")
            except Exception:
                pass
        canvas.restoreState()

    doc = SimpleDocTemplate(
        str(out_path), pagesize=A4,
        leftMargin=MARGIN_X, rightMargin=MARGIN_X,
        topMargin=TOP_MARGIN, bottomMargin=BOTTOM_MARGIN,
        title=f"{name}（{symbol}）每日复盘 · {snapshot.get('report_date', '')}",
        author="瞰·清 · 自选股资讯台",
        subject="公开信息整理与规则化归纳，不构成投资建议",
    )

    story: list[Any] = []
    story.append(Spacer(1, 2))
    story.append(_p("DAILY STOCK REVIEW  ·  每日自选股复盘", st["kicker"]))
    title_row = Table([[
        Paragraph(f'{escape(name)} <font size="11" color="#7d8881">{escape(symbol)} · {escape(str(stock.get("exchange") or ""))}</font>', st["h1"]),
        Paragraph(f'{escape(role_label)}<br/><font size="9" color="#59675f">{escape(industry)}</font>', st["sub"]),
    ]], colWidths=[CONTENT_W * 0.72, CONTENT_W * 0.28])
    title_row.setStyle(TableStyle([
        ("VALIGN", (0, 0), (0, 0), "BOTTOM"), ("VALIGN", (1, 0), (1, 0), "BOTTOM"),
        ("ALIGN", (1, 0), (1, 0), "RIGHT"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    story.append(title_row)
    if stale_flags or run_partial:
        msg = "提示：本次更新有部分板块沿用最近一次成功数据（详见各节及网站标注）。本 PDF 未使用任何虚构行情或资讯。"
        story.append(_boxed([Paragraph(escape(msg), st["small"])], bg=C_AMBER_BG, border=HexColor("#e7c88e"), pad=8))
        story.append(Spacer(1, 7))

    # Quote hero
    pct = _num(quote.get("change_pct"))
    dcolor = _dir_color(pct)
    dclass = _dir_class(pct)
    change = _num(quote.get("change"))
    price_str = fmt_price(quote.get("price"), stock)
    ccy = currency_label(stock)
    change_line = "—"
    if change is not None or pct is not None:
        bits = []
        if change is not None:
            bits.append(f"{change:+.3f}" if _price_digits(stock) == 3 else f"{change:+.2f}")
        if pct is not None:
            bits.append(f"{pct:+.2f}%")
        change_line = "　".join(bits)
    as_of_text = _short_date(quote.get("as_of"), with_time=True) if quote.get("as_of") else "—"
    hero_top = Table([[
        [
            Paragraph("现价", st["quote_label"]),
            Paragraph(f'{escape(price_str)} <font size="10" color="#59675f">{escape(ccy)}</font>', st["price"]),
        ],
        [
            Paragraph(f'<font color="{dcolor.hexval()}"><b>{escape(change_line)}</b></font>', st["change"]),
            Paragraph(f'行情时间：{escape(as_of_text)}<br/>来源：{escape(str(quote.get("source") or "—"))}', st["change_sub"]),
        ],
    ]], colWidths=[CONTENT_W * 0.56, CONTENT_W * 0.44])
    hero_top.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))

    def metric_cell(label: str, value: str) -> Paragraph:
        return Paragraph(f'<font size="7.6" color="#7d8881">{escape(label)}</font><br/><font size="11.2" color="#1f2a24"><b>{escape(value)}</b></font>', st["metric"])

    def quote_val(key: str) -> str:
        return "—" if quote.get(key) is None else fmt_price(quote.get(key), stock)

    amplitude = _num(quote.get("amplitude_pct"))
    if amplitude is None:
        q_high, q_low, q_prev = _num(quote.get("high")), _num(quote.get("low")), _num(quote.get("prev_close"))
        if q_high is not None and q_low is not None and q_prev:
            amplitude = (q_high - q_low) / q_prev * 100.0

    metrics = [
        [metric_cell("昨收", quote_val("prev_close")), metric_cell("今开", quote_val("open")), metric_cell("最高", quote_val("high")), metric_cell("最低", quote_val("low"))],
        [metric_cell("成交量", fmt_volume(quote)), metric_cell("成交额", fmt_big(quote.get("amount")) + (ccy if quote.get("amount") is not None else "")),
         metric_cell("换手率", fmt_pct(quote.get("turnover_pct"), signed=False)), metric_cell("振幅", fmt_pct(amplitude, signed=False) if amplitude is not None else "—")],
        [metric_cell("市盈率(PE)", "—" if _num(quote.get("pe")) is None else fmt_plain(quote.get("pe"), 2)),
         metric_cell("市净率(PB)", "—" if _num(quote.get("pb")) is None else fmt_plain(quote.get("pb"), 2)),
         metric_cell("总市值", (fmt_big(quote.get("market_cap")) + ccy) if quote.get("market_cap") is not None else "—"),
         metric_cell("市场", market_label(stock))],
    ]
    metric_tbl = Table(metrics, colWidths=[CONTENT_W / 4] * 4)
    metric_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), C_PAPER),
        ("BOX", (0, 0), (-1, -1), 0.5, C_LINE_SOFT),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, C_LINE_SOFT),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    hero_box = _boxed([hero_top, metric_tbl], bg=C_CARD, border=C_LINE, pad=11)
    story.append(hero_box)
    story.append(Spacer(1, 8))

    # Keywords row
    tags = _top_keywords(stock, config_stock)
    tag_html = "　".join(
        f'<font color="#17545e" backColor="#e8f0ec"> {escape(t)} </font>' for t in tags
    )
    story.append(_boxed([Paragraph(f'<font color="#b8863b"><b>关键词</b></font>　{tag_html}', st["tag"])], bg=C_GOLD_BG, border=HexColor("#e8d9b9"), pad=8))
    story.append(Spacer(1, 10))

    # Conclusion
    story.append(KeepTogether([
        _section_header("结论", "规则观点与当日位置，属于分析判断", st),
        _boxed([Paragraph(_build_conclusion(stock, tech, st), st["body"])], bg=C_GREEN_BG, border=HexColor("#c9ded3"), pad=11),
    ]))
    story.append(Spacer(1, 10))

    # Support / resistance
    support_rows = tech.get("supports") or [Level(None, "—", "暂无")]
    resist_rows = tech.get("resistances") or [Level(None, "—", "暂无")]
    rows: list[list[Any]] = [[
        Paragraph('<font color="#2f6b4f"><b>支撑位</b></font>', st["small"]),
        Paragraph('<font color="#2f6b4f"><b>依据</b></font>', st["small"]),
        Paragraph('<font color="#b4462f"><b>压力位</b></font>', st["small"]),
        Paragraph('<font color="#b4462f"><b>依据</b></font>', st["small"]),
    ]]
    for i in range(3):
        s_lvl = support_rows[i] if i < len(support_rows) else Level(None, "—", "—")
        r_lvl = resist_rows[i] if i < len(resist_rows) else Level(None, "—", "—")
        rows.append([
            Paragraph(f"<b>{escape(fmt_price(s_lvl.value, stock))}</b>", st["metric"]) if s_lvl.value is not None else Paragraph("—", st["small"]),
            Paragraph(f'{escape(s_lvl.label)}<br/><font size="7.6" color="#7d8881">{escape(s_lvl.note)}</font>', st["small"]),
            Paragraph(f"<b>{escape(fmt_price(r_lvl.value, stock))}</b>", st["metric"]) if r_lvl.value is not None else Paragraph("—", st["small"]),
            Paragraph(f'{escape(r_lvl.label)}<br/><font size="7.6" color="#7d8881">{escape(r_lvl.note)}</font>', st["small"]),
        ])
    lvl_tbl = Table(rows, colWidths=[70, CONTENT_W / 2 - 70, 70, CONTENT_W / 2 - 70])
    lvl_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), C_PAPER),
        ("BOX", (0, 0), (-1, -1), 0.8, C_LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, C_LINE_SOFT),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(KeepTogether([
        _section_header("关键位置：支撑与压力", "由近 20/60 日高低点与均线规则计算，非预测", st),
        lvl_tbl,
    ]))
    story.append(Spacer(1, 10))

    # Position / volume
    story.append(KeepTogether([
        _section_header("位置 · 量能", "基于行情与历史成交数据的客观计算", st),
        _boxed([Paragraph(escape(_build_position_text(stock, tech)), st["body"])], pad=10),
    ]))
    story.append(Spacer(1, 10))

    # Operation framework
    story.append(KeepTogether([
        _section_header("操作思路", "观察框架，不构成具体买卖指令", st),
        _boxed([Paragraph(escape(_build_operation_text(stock, tech)), st["body"])], bg=C_GOLD_BG, border=HexColor("#e8d9b9"), pad=10),
    ]))
    story.append(Spacer(1, 10))

    # 3-dimension card
    review = config_stock.get("review") or {}
    def prof_cell(label: str, text: str) -> list[Any]:
        return [Paragraph(escape(label), st["profile_title"]), Paragraph(escape(text or "—"), st["profile_body"])]
    prof_tbl = Table([[
        prof_cell("行业地位", review.get("industry_position") or stock.get("profile") or "—"),
        prof_cell("国际影响力", review.get("global_influence") or "—"),
        prof_cell("成长空间", review.get("growth_space") or "—"),
    ]], colWidths=[CONTENT_W / 3] * 3)
    prof_tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), C_PAPER),
        ("BOX", (0, 0), (-1, -1), 0.8, C_LINE),
        ("INNERGRID", (0, 0), (-1, -1), 0.5, C_LINE_SOFT),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 9), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    story.append(KeepTogether([
        _section_header("三维度资料卡", "行业地位 / 国际影响力 / 成长空间 · 定性背景，非今日新闻", st),
        prof_tbl,
    ]))
    story.append(Spacer(1, 10))

    # Fundamentals & valuation
    fund_flows: list[Any] = []
    profile_text = stock.get("profile") or "暂无公司业务简介。"
    fund_flows.append(Paragraph(escape(profile_text), st["body"]))
    valuation = "；".join(_valuation_text(stock, st)) + "。"
    fund_flows.append(Paragraph(escape(valuation), st["body_small"]))
    reports = [i for i in (stock.get("items") or []) if i.get("category") == "financial_report"]
    reports.sort(key=lambda x: x.get("published_ts") or 0, reverse=True)
    if reports:
        for item in reports[:2]:
            title = escape(str(item.get("title") or "定期报告"))
            src = escape(str(item.get("source") or "来源未标注"))
            date = escape(_short_date(item.get("published_at")))
            link = _link(item.get("url") or item.get("pdf_url"), "查看原文 ↗")
            fund_flows.append(Paragraph(f"· {title}　<font size='7.8' color='#7d8881'>{src} · {date}</font>　{link}", st["body_small"]))
    else:
        fund_flows.append(Paragraph("本次抓取范围内暂无新的定期报告条目；可到公司公告或投资者关系页核对完整财报。", st["small"]))
    story.append(KeepTogether([
        _section_header("基本面与估值", "实时估值指标 + 公司业务简介 + 最新定期报告", st),
        _boxed(fund_flows, pad=10),
    ]))
    story.append(Spacer(1, 10))

    # Positive / negative factors
    pos = analysis.get("positive") or []
    neg = analysis.get("negative") or []
    watch = analysis.get("watch") or []
    factor_header = _section_header("潜在利好与利空线索", "规则归纳，每条附依据；属于分析判断，不构成买卖指令", st)
    factor_blocks: list[KeepTogether] = []
    for label, items, color, limit in (
        ("潜在利好因素", pos, C_UP, 3),
        ("潜在利空因素", neg, C_DOWN, 2),
        ("待观察事项", watch, C_WARN, 1),
    ):
        if len(items) > limit:
            label = f"{label}（展示 {limit} / {len(items)} 条）"
        else:
            label = f"{label}（{len(items)} 条）"
        label_flow = Paragraph(f'<font color="{color.hexval()}"><b>{escape(label)}</b></font>', st["box_title"])
        if not items:
            body_flow = _boxed([Paragraph("当前规则未识别出相关线索。", st["small"])], pad=8)
            factor_blocks.append(KeepTogether([label_flow, body_flow]))
            continue
        rows = _factor_rows(items, color, limit)
        tbl_rows = [[left, right] for left, right in rows]
        tbl = Table(tbl_rows, colWidths=[54, CONTENT_W - 54])
        style_cmds = [
            ("BACKGROUND", (0, 0), (-1, -1), C_CARD),
            ("BOX", (0, 0), (-1, -1), 0.7, C_LINE),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]
        if len(tbl_rows) > 1:
            style_cmds.append(("LINEBELOW", (0, 0), (-1, -2), 0.4, C_LINE_SOFT))
        tbl.setStyle(TableStyle(style_cmds))
        factor_blocks.append(KeepTogether([label_flow, tbl]))
    if factor_blocks:
        story.append(KeepTogether([factor_header] + factor_blocks[0]._content))
        for block in factor_blocks[1:]:
            story.append(Spacer(1, 4))
            story.append(block)
    else:
        story.append(factor_header)
    story.append(Spacer(1, 10))

    # Latest updates
    news_header = _section_header("最新动态", "按发布时间由新到旧 · 点击标题或“查看原文”可打开原链接", st)
    items = list(stock.get("items") or [])
    items.sort(key=lambda x: (x.get("published_ts") or 0, x.get("importance") or 0), reverse=True)
    top_items = items[:6]
    if top_items:
        news_rows: list[list[Any]] = []
        for item in top_items:
            cat = item.get("category_label") or item.get("category") or "资讯"
            date = _short_md(item.get("published_at"))
            title = escape(str(item.get("title") or "未命名资讯"))
            url = _safe_url(item.get("url") or item.get("pdf_url"))
            title_html = f'<link href="{escape(url, {chr(34): "&quot;"})}" color="#1f2a24">{title}</link>' if url else title
            src = escape(str(item.get("source") or "来源未标注"))
            full_time = escape(_short_date(item.get("published_at"), with_time=True))
            stale = " · 沿用上次成功数据" if item.get("is_stale") else ""
            link = _link(url, "查看原文 ↗")
            meta = f"<font size='7.6' color='#7d8881'>{src} · {full_time}{stale}</font>"
            if link:
                meta += f"　{link}"
            news_rows.append([Paragraph(f"<b>{date}</b><br/><font size='7.4' color='#7d8881'>{escape(cat)}</font>", st["small"]),
                              [Paragraph(title_html, st["news_title"]), Paragraph(meta, st["news_meta"])]])
        news_tbl = Table(news_rows, colWidths=[52, CONTENT_W - 52])
        style_cmds = [
            ("BACKGROUND", (0, 0), (-1, -1), C_CARD),
            ("BOX", (0, 0), (-1, -1), 0.7, C_LINE),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
            ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]
        if len(news_rows) > 1:
            style_cmds.append(("LINEBELOW", (0, 0), (-1, -2), 0.4, C_LINE_SOFT))
        news_tbl.setStyle(TableStyle(style_cmds))
        story.append(KeepTogether([news_header, news_tbl]))
    else:
        story.append(KeepTogether([news_header, _boxed([Paragraph("本次未获取到可用的最新资讯。", st["small"])], pad=8)]))
    story.append(Spacer(1, 10))

    # Sources & disclaimer
    src_bits = []
    if quote.get("source"):
        src_bits.append(f"实时行情：{quote.get('source')}（{_short_date(quote.get('as_of'), with_time=True)}）")
    if stock.get("history_source"):
        src_bits.append(f"历史行情：{stock.get('history_source')}（{tech.get('history_len', 0)} 个交易日）")
    src_bits.append("公告/财报：巨潮资讯网、香港交易所披露易、基金公告；官网新闻：上市公司官网；媒体/行业/政策/对手：东方财富公开资讯")
    story.append(_boxed([
        Paragraph('<font color="#b8863b"><b>数据来源与说明</b></font>', st["small"]),
        Paragraph(escape("；".join(src_bits) + "。所有资讯均保留原文链接；若某类数据本次未更新，则沿用最近一次成功数据并已在条目中标注。"), st["small"]),
        Paragraph(escape("风险提示：本 PDF 仅对公开信息进行整理与规则化归纳，所有“利好/利空/偏积极/偏谨慎/操作思路”均为分析判断或观察框架，不构成投资建议，也不作为买卖指令。股市有风险，投资需谨慎。"), st["small"]),
    ], bg=C_PAPER, border=C_LINE, pad=9))

    doc.build(story, onFirstPage=on_page, onLaterPages=on_page)
    return out_path


def review_pdf_filename(symbol: str) -> str:
    safe = re.sub(r"[^0-9A-Za-z._-]", "", str(symbol)) or "stock"
    return f"{safe}-daily-review.pdf"


def generate_all_review_pdfs(
    snapshot: dict[str, Any],
    site_dir: Path,
    config: dict[str, Any],
    *,
    logger=print,
) -> dict[str, dict[str, Any]]:
    """Generate one latest PDF per stock in the snapshot. Returns metadata by symbol."""
    site_dir = Path(site_dir)
    pdf_dir = site_dir / "pdfs"
    pdf_dir.mkdir(parents=True, exist_ok=True)
    cfg_by_symbol = {str(s.get("symbol")): s for s in (config.get("stocks") or []) if isinstance(s, dict)}
    generated_ts = int(snapshot.get("generated_ts") or 0)
    result: dict[str, dict[str, Any]] = {}
    for stock in snapshot.get("stocks") or []:
        symbol = str(stock.get("symbol") or "")
        if not symbol:
            continue
        out_path = pdf_dir / review_pdf_filename(symbol)
        try:
            generate_review_pdf(snapshot, stock, cfg_by_symbol.get(symbol, {}), out_path)
            rel_url = f"pdfs/{out_path.name}"
            if generated_ts:
                rel_url += f"?v={generated_ts}"
            info = {
                "url": rel_url,
                "file": f"pdfs/{out_path.name}",
                "report_date": snapshot.get("report_date"),
                "generated_at": snapshot.get("generated_at"),
                "generated_label": snapshot.get("generated_label"),
                "title": f"{stock.get('name')}每日复盘",
                "size_bytes": out_path.stat().st_size,
            }
            stock["review_pdf"] = info
            result[symbol] = info
            logger(f"  PDF → {out_path.name} ({info['size_bytes'] / 1024:.0f} KB)")
        except Exception as exc:  # noqa: BLE001
            logger(f"  ! [PDF/{symbol}] 生成失败：{type(exc).__name__}: {exc}")
            stock.pop("review_pdf", None)
    return result
