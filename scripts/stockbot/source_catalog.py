"""Two-level source catalogue for the news filter.

First level groups follow the user's reference list:
监管 + 证券官方 / 证券专业权威媒体 / 快讯与综合财经媒体, plus a separate
group for listed-company official websites.  Every collected item is mapped to
exactly one group and one concrete website so the front end can offer
first-level and second-level filters without hard-coding labels in JS.
"""
from __future__ import annotations

from urllib.parse import urlsplit

SOURCE_GROUPS: dict[str, dict[str, str]] = {
    "official": {"label": "监管·证券官方", "order": "1"},
    "professional": {"label": "证券权威媒体", "order": "2"},
    "fast": {"label": "快讯·综合财经", "order": "3"},
    "company": {"label": "上市公司官网", "order": "4"},
}

# Second-level site chips always follow this order inside a first-level group.
SITE_ORDER: list[str] = [
    "证监会官网",
    "上交所",
    "深交所",
    "北交所",
    "巨潮资讯网",
    "中国投资者网",
    "中国政府网·部委",
    "港交所披露易",
    "美国SEC",
    "天天基金",
    "中证网",
    "上海证券报·中国证券网",
    "证券时报网",
    "经济日报",
    "央视财经",
    "财联社",
    "每日经济新闻",
    "第一财经",
    "东方财富网",
    "其他财经媒体",
    "公司官网",
]

SITE_HOMEPAGES: dict[str, str] = {
    "证监会官网": "https://www.csrc.gov.cn/",
    "上交所": "https://www.sse.com.cn/",
    "深交所": "https://www.szse.cn/",
    "北交所": "https://www.bse.cn/",
    "巨潮资讯网": "http://www.cninfo.com.cn/",
    "中国投资者网": "https://www.investor.org.cn/",
    "中国政府网·部委": "https://www.gov.cn/",
    "港交所披露易": "https://www1.hkexnews.hk/",
    "美国SEC": "https://www.sec.gov/edgar/search/",
    "天天基金": "https://fund.eastmoney.com/",
    "中证网": "https://www.cs.com.cn/",
    "上海证券报·中国证券网": "https://www.cnstock.com/",
    "证券时报网": "https://www.stcn.com/",
    "经济日报": "http://www.ce.cn/",
    "央视财经": "https://finance.cctv.com/",
    "财联社": "https://www.cls.cn/",
    "每日经济新闻": "https://www.nbd.com.cn/",
    "第一财经": "https://www.yicai.com/",
    "东方财富网": "https://finance.eastmoney.com/",
}

# Order matters: more specific names come before general ones.
_NAME_RULES: list[tuple[str, str, str]] = [
    (r"巨潮", "official", "巨潮资讯网"),
    (r"香港交易所|港交所|披露易", "official", "港交所披露易"),
    (r"美国证券|SEC|EDGAR", "official", "美国SEC"),
    (r"天天基金", "official", "天天基金"),
    (r"中国证监会|证监会", "official", "证监会官网"),
    (r"上海证券交易所|上交所", "official", "上交所"),
    (r"深圳证券交易所|深交所", "official", "深交所"),
    (r"北京证券交易所|北交所", "official", "北交所"),
    (r"中国投资者网|投资者网", "official", "中国投资者网"),
    (r"中国政府网|国务院|中国人民银行|央行|财政部|发改委|工信部|商务部|统计局|医保局|药监局|金融监管总局", "official", "中国政府网·部委"),
    (r"中国证券报|中证网", "professional", "中证网"),
    (r"上海证券报|中国证券网", "professional", "上海证券报·中国证券网"),
    (r"证券时报", "professional", "证券时报网"),
    (r"经济日报", "professional", "经济日报"),
    (r"央视财经|央视", "professional", "央视财经"),
    (r"财联社", "fast", "财联社"),
    (r"每日经济新闻|每经", "fast", "每日经济新闻"),
    (r"第一财经|一财", "fast", "第一财经"),
    (r"东方财富", "fast", "东方财富网"),
]

_DOMAIN_RULES: list[tuple[str, str, str]] = [
    ("cninfo.com.cn", "official", "巨潮资讯网"),
    ("hkexnews.hk", "official", "港交所披露易"),
    ("sec.gov", "official", "美国SEC"),
    ("fund.eastmoney.com", "official", "天天基金"),
    ("csrc.gov.cn", "official", "证监会官网"),
    ("investor.org.cn", "official", "中国投资者网"),
    ("sse.com.cn", "official", "上交所"),
    ("szse.cn", "official", "深交所"),
    ("bse.cn", "official", "北交所"),
    ("gov.cn", "official", "中国政府网·部委"),
    ("cs.com.cn", "professional", "中证网"),
    ("cnstock.com", "professional", "上海证券报·中国证券网"),
    ("stcn.com", "professional", "证券时报网"),
    ("ce.cn", "professional", "经济日报"),
    ("cctv.com", "professional", "央视财经"),
    ("cls.cn", "fast", "财联社"),
    ("nbd.com.cn", "fast", "每日经济新闻"),
    ("yicai.com", "fast", "第一财经"),
    ("eastmoney.com", "fast", "东方财富网"),
]

FALLBACK_SITE = "其他财经媒体"


def _origin(url: str) -> str:
    try:
        parts = urlsplit(url or "")
        if parts.scheme in ("http", "https") and parts.netloc:
            return f"{parts.scheme}://{parts.netloc}/"
    except ValueError:
        pass
    return ""


def classify_source(source: str, url: str = "", category: str = "") -> tuple[str, str, str]:
    """Return ``(group_code, site_label, site_homepage)`` for an item.

    The site's own name is checked before the URL host: Eastmoney search often
    indexes articles from 证券时报/财联社 on an eastmoney.com URL, and readers
    expect the filter to follow the named publication rather than the CDN host.
    """
    source = str(source or "").strip()
    if category == "official_news":
        return "company", "公司官网", _origin(url)
    for pattern, group, site in _NAME_RULES:
        if source and re_search(pattern, source):
            return group, site, SITE_HOMEPAGES.get(site) or _origin(url)
    # A named outlet that is not in the reference list must not be mislabelled as
    # the hosting portal (Eastmoney often reprints 21世纪经济报道 / 证券日报 etc.).
    if source and source not in ("来源未标注", "东方财富资讯"):
        return "fast", FALLBACK_SITE, _origin(url)
    host = ""
    try:
        host = (urlsplit(url or "").netloc or "").lower()
    except ValueError:
        host = ""
    for suffix, group, site in _DOMAIN_RULES:
        if host == suffix or host.endswith("." + suffix):
            return group, site, SITE_HOMEPAGES.get(site) or _origin(url)
    return "fast", FALLBACK_SITE, _origin(url)


def re_search(pattern: str, text: str) -> bool:
    import re

    return bool(re.search(pattern, text, re.I))


def group_label(code: str) -> str:
    return (SOURCE_GROUPS.get(code) or {}).get("label", "其他来源")