"""Normalised news / filing item helpers."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from .source_catalog import classify_source, group_label
from .utils import TZ, canonical_url, clean_text, fmt_datetime, now_iso, parse_time_bj, stable_id, truncate

CATEGORY_LABELS = {
    "announcement": "公告",
    "financial_report": "财报",
    "official_news": "官网新闻",
    "media": "媒体报道",
    "industry": "行业动态",
    "policy": "政策动态",
    "competitor": "对手动态",
}

CATEGORY_ORDER = {
    "financial_report": 1,
    "announcement": 2,
    "official_news": 3,
    "media": 4,
    "policy": 5,
    "industry": 6,
    "competitor": 7,
}

FINANCIAL_REPORT_RE = re.compile(
    r"(年度报告|半年度报告|季度报告|第一季度报告|第三季度报告|一季度报告|三季度报告|"
    r"年报|半年报|季报|业绩预告|业绩快报|业绩预增|业绩预减|业绩扭亏|财务报告|财务报表|"
    r"审计报告|内部控制评价报告|ESG报告|社会责任报告|环境、社会及治理报告|"
    r"ANNUAL REPORT|INTERIM REPORT|QUARTERLY REPORT|FORM 10-K|FORM 10-Q|10-K|10-Q|20-F|6-K)",
    re.I,
)

MATERIAL_EVENT_RE = re.compile(
    r"(权益分派|利润分配|分红|派息|回购|增持|减持|解禁|限售股|业绩预告|业绩快报|"
    r"季度报告|半年度报告|年度报告|重大合同|中标|签订|战略合作|收购|重组|资产重组|"
    r"可转债|公司债券|中期票据|超短期融资券|股东大会|股东会|董事会决议|监事会决议|"
    r"停牌|复牌|复牌公告|立案|调查|处罚|监管函|警示函|问询函|诉讼|仲裁|退市|风险提示|"
    r"变更会计师事务所|会计政策变更|会计估计变更|计提减值|商誉减值|股权激励|员工持股|"
    r"董事长|总经理|财务总监|董事会秘书|辞职|聘任|权益变动|要约收购|重大事项|"
    r"年度业绩|季度业绩|半年度业绩|运营数据|经营数据|产销数据|发电量|股票交易异常波动)",
    re.I,
)


def detect_event_type(title: str) -> str | None:
    t = clean_text(title)
    mapping = [
        ("分红回报", r"权益分派|利润分配|分红|派息"),
        ("股份变动", r"回购|增持|减持|解禁|限售股|权益变动|要约收购"),
        ("业绩发布", r"业绩预告|业绩快报|业绩预增|业绩预减|季度报告|半年度报告|年度报告|年报|半年报|季报|经营数据|运营数据|产销数据"),
        ("重大经营", r"重大合同|中标|签订|战略合作|收购|重组|资产重组|项目投产|投产"),
        ("融资与资本", r"可转债|公司债券|中期票据|超短期融资券|定增|非公开发行|配股|发行股份"),
        ("公司治理", r"股东大会|股东会|董事会|监事会|辞职|聘任|换届|选举|公司章程|股权激励|员工持股"),
        ("监管与风险", r"立案|调查|处罚|监管函|警示函|问询函|诉讼|仲裁|退市|风险提示|停牌|复牌|异常波动|计提减值|商誉减值"),
    ]
    for label, pattern in mapping:
        if re.search(pattern, t):
            return label
    return None


def make_item(
    *,
    stock: dict[str, Any],
    category: str,
    title: str,
    url: str,
    source: str,
    published_at: Any,
    snippet: str = "",
    provider: str = "",
    source_type: str = "media",
    pdf_url: str = "",
    precision: str = "minute",
    competitor: str = "",
    extra: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Create a normalised item; returns None when mandatory fields are absent."""
    title = clean_text(title)
    url = clean_text(url)
    source = clean_text(source) or "来源未标注"
    dt = parse_time_bj(published_at) if not isinstance(published_at, datetime) else published_at.astimezone(TZ)
    if not title or not url or not dt:
        return None
    canonical = canonical_url(url)
    item_id = stable_id(category, stock.get("symbol", ""), canonical or title, dt.strftime("%Y-%m-%d"), prefix="it")
    item: dict[str, Any] = {
        "id": item_id,
        "stock_symbol": stock.get("symbol", ""),
        "stock_name": stock.get("name", ""),
        "category": category,
        "category_label": CATEGORY_LABELS.get(category, category),
        "title": title,
        "snippet": truncate(snippet, 180),
        "url": url,
        "canonical_url": canonical,
        "pdf_url": clean_text(pdf_url) or None,
        "source": source,
        "source_type": source_type,
        "provider": provider,
        "published_at": fmt_datetime(dt),
        "published_ts": int(dt.timestamp()),
        "published_precision": precision if precision in ("minute", "day") else "minute",
        "fetched_at": now_iso(),
        "is_stale": False,
        "competitor": clean_text(competitor) or None,
    }
    if extra:
        item.update(extra)
    group_code, site, home = classify_source(source, url, category)
    item["source_group"] = item.get("source_group") or group_code
    item["source_group_label"] = item.get("source_group_label") or group_label(item["source_group"])
    item["source_site"] = item.get("source_site") or site
    item["source_home"] = item.get("source_home") or home
    # The readable page for this item: CNINFO's HTML detail page when present,
    # otherwise the article itself (media/company pages are already HTML).
    item["source_page_url"] = (
        item.get("source_page_url")
        or item.get("official_detail_url")
        or url
    )
    return item


def is_financial_report_title(title: str) -> bool:
    return bool(FINANCIAL_REPORT_RE.search(clean_text(title)))


def report_label(title: str) -> str:
    t = clean_text(title)
    if re.search(r"第三季度报告|三季度报告|三季报", t):
        return "三季报"
    if re.search(r"第一季度报告|一季度报告|一季报", t):
        return "一季报"
    if re.search(r"半年度报告|半年报|中期报告|INTERIM", t, re.I):
        return "半年报"
    if re.search(r"年度报告|年报|ANNUAL REPORT|10-K|20-F", t, re.I):
        return "年报"
    if re.search(r"业绩预告", t):
        return "业绩预告"
    if re.search(r"业绩快报", t):
        return "业绩快报"
    if re.search(r"10-Q|QUARTERLY", t, re.I):
        return "季报"
    return "财报"