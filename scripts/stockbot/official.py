"""Official company website news adapters."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup

from .models import make_item
from .utils import (
    clean_text, is_within_days, now_bj, parse_time_bj, response_text, sleep_brief, truncate,
)

DATE_RE = re.compile(r"(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?")


class OfficialError(RuntimeError):
    pass


def _absolute(base: str, href: str) -> str:
    return urljoin(base, (href or "").strip())


def _soup(session, url: str, timeout: float) -> tuple[BeautifulSoup, str]:
    resp = session.get(url, headers={"Referer": url}, timeout=timeout)
    resp.raise_for_status()
    text = response_text(resp)
    return BeautifulSoup(text, "html.parser"), resp.url


def _news_item(stock: dict[str, Any], *, title: str, url: str, published: Any, snippet: str = "", note: str | None = None) -> dict[str, Any] | None:
    extra = {"date_note": note} if note else None
    return make_item(
        stock=stock,
        category="official_news",
        title=title,
        url=url,
        source=f"{stock.get('name', '')}官网",
        source_type="company",
        provider="official_site",
        published_at=published,
        precision="day",
        snippet=snippet or "公司官网发布的新闻或动态，可点击查看原文。",
        extra=extra,
    )


def _moutai(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.moutaichina.com/mtgf/xwzx/gsxw/index.html"
    soup, final_url = _soup(session, url, timeout)
    items = []
    for anchor in soup.select("a[href*='/article_']"):
        title_node = anchor.select_one(".newTitle")
        date_node = anchor.select_one(".newData")
        desc_node = anchor.select_one(".newIntroduce")
        title = clean_text(title_node.get_text(" ")) if title_node else clean_text(anchor.get_text(" "))
        if title.endswith("..."):
            title = title[:-3]
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        item = _news_item(
            stock, title=title, url=_absolute(final_url, anchor.get("href")),
            published=date_text, snippet=clean_text(desc_node.get_text(" ")) if desc_node else "",
        )
        if item:
            items.append(item)
    return items, None


def _pingan(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.pingan.cn/zh/common/pinganxinwen_zh.shtml"
    soup, final_url = _soup(session, url, timeout)
    items = []
    for li in soup.find_all("li"):
        anchor = li.find("a", href=re.compile(r"/cn_news/"))
        if not anchor:
            continue
        date_node = li.find("span")
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        if not DATE_RE.search(date_text):
            continue
        title = anchor.get("title") or anchor.get_text(" ")
        item = _news_item(stock, title=clean_text(title), url=_absolute(final_url, anchor.get("href")), published=date_text)
        if item:
            items.append(item)
    return items, None


def _cypc(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.cypc.com.cn/cypc/zxgg99/xwzx29/ssxw/index.html"
    soup, final_url = _soup(session, url, timeout)
    items = []
    boxes = soup.select("li.news_01")
    for box in boxes:
        anchor = box.select_one(".li_title a") or box.find("a", href=re.compile(r"/ssxw/"))
        if not anchor:
            continue
        title = anchor.get("title") or anchor.get_text(" ")
        date_node = box.select_one(".li_time")
        summary_node = box.select_one(".li_summary")
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        if not DATE_RE.search(date_text):
            match = re.search(r"/(20\d{2})(\d{2})(\d{2})", anchor.get("href", ""))
            date_text = f"{match.group(1)}-{match.group(2)}-{match.group(3)}" if match else ""
        item = _news_item(
            stock, title=clean_text(title), url=_absolute(final_url, anchor.get("href")),
            published=date_text, snippet=clean_text(summary_node.get_text(" ")) if summary_node else "",
        )
        if item:
            items.append(item)
    return items, None


def _hengrui(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.hengrui.com/media/index.html"
    soup, final_url = _soup(session, url, timeout)
    items = []
    seen: set[str] = set()
    for anchor in soup.find_all("a", href=re.compile(r"/media/detail-")):
        href = _absolute(final_url, anchor.get("href"))
        if href in seen:
            continue
        seen.add(href)
        container = anchor.find_parent("div", class_=lambda c: c and "area_50" in c)
        title_node = container.find("h3") if container else None
        date_node = container.find("p") if container else None
        title = clean_text(title_node.get_text(" ")) if title_node else ""
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        if not title or not DATE_RE.search(date_text):
            # Fallback: look back in the parent block for a heading + date.
            text = clean_text(anchor.parent.get_text(" ")) if anchor.parent else ""
            dates = DATE_RE.findall(text)
            if not title:
                title = clean_text(anchor.get("title") or "")
            if dates and not DATE_RE.search(date_text):
                y, m, d = dates[-1]
                date_text = f"{y}-{m}-{d}"
        item = _news_item(stock, title=title, url=href, published=date_text)
        if item:
            items.append(item)
    return items, None


def _wanhua(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.whchem.com/column/100/"
    soup, final_url = _soup(session, url, timeout)
    items = []
    seen: set[str] = set()
    boxes = soup.select(".text_box, .text_item_inner")
    for box in boxes:
        title_node = box.select_one(".new_title")
        link_node = (
            box.select_one(".new_title a")
            or box.find("a", href=re.compile(r"/cmscontent/"))
        )
        if not title_node or not link_node:
            continue
        link = _absolute(final_url, link_node.get("href"))
        if link in seen:
            continue
        seen.add(link)
        date_node = box.select_one(".time")
        desc_node = box.select_one(".des")
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        item = _news_item(
            stock, title=clean_text(title_node.get_text(" ")), url=link,
            published=date_text, snippet=clean_text(desc_node.get_text(" ")) if desc_node else "",
        )
        if item:
            items.append(item)
    return items, None


def _midea(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.midea.com.cn/zh/about-midea/news"
    soup, final_url = _soup(session, url, timeout)
    items = []
    seen: set[str] = set()
    containers = soup.select(".mgws-news-list-container")
    for box in containers[: max_items + 2]:
        anchor = box.find("a", href=True)
        if not anchor:
            continue
        link = _absolute(final_url, anchor["href"])
        if link in seen or "/news/" not in link:
            continue
        seen.add(link)
        title_node = box.select_one(".mgws-news-list-content-title")
        desc_node = box.select_one(".mgws-news-list-content-desc")
        title = clean_text(title_node.get_text(" ")) if title_node else clean_text(anchor.get_text(" "))
        if not title:
            continue
        # The list page has no visible date; each article embeds a page update date.
        try:
            detail_resp = session.get(link, timeout=timeout)
            detail_resp.raise_for_status()
            detail = response_text(detail_resp)
            # The page embeds a JSON-LD-ish string with escaped quotes and \u002D dashes.
            normalized = (
                detail.replace("\\x22", '"')
                .replace("\\u002D", "-")
                .replace("\\u002d", "-")
            )
            match = re.search(r'repo:modifyDate.{0,12}?(20\d{2})-(\d{2})-(\d{2})', normalized)
            if not match:
                continue
            date_text = f"{match.group(1)}-{match.group(2)}-{match.group(3)}"
        except Exception:  # noqa: BLE001
            continue
        finally:
            sleep_brief(0.15)
        item = _news_item(
            stock, title=title, url=link, published=date_text,
            snippet=clean_text(desc_node.get_text(" ")) if desc_node else "",
            note="官网页面更新日期",
        )
        if item:
            items.append(item)
    return items, None


def _byd(session, stock, cfg, timeout, max_items):
    # BYD's news list is rendered client-side from a search API, so static HTML
    # contains no dated article list. Report an explicit note instead of guessing.
    url = cfg.get("news_url") or "https://www.byd.com/cn/news"
    resp = session.get(url, timeout=timeout)
    resp.raise_for_status()
    return [], "该官网新闻列表由脚本动态加载，暂无法从静态页面自动提取，请点击“公司官网”查看。"


def _cmb(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.cmbchina.com/cmbinfo/news/"
    resp = session.get(url, timeout=timeout)
    resp.raise_for_status()
    text = response_text(resp)
    if "umi." in text or "Std_StranJF" in text or len(text) < 15000:
        return [], "该官网新闻页有访问校验（动态加载），暂无法自动提取，请点击“公司官网”查看。"
    return _generic_parse(text, url, stock, final_url=resp.url), None


def _generic_parse(html: str, url: str, stock: dict[str, Any], final_url: str | None = None) -> list[dict[str, Any]]:
    soup = BeautifulSoup(html, "html.parser")
    base = final_url or url
    host = urlsplit(base).netloc.replace("www.", "")
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for anchor in soup.find_all("a", href=True):
        href = _absolute(base, anchor["href"])
        if urlsplit(href).netloc.replace("www.", "") != host:
            continue
        text = clean_text(anchor.get_text(" "))
        if len(text) < 8:
            continue
        parent_text = clean_text(anchor.parent.get_text(" "))[:300] if anchor.parent else text
        match = DATE_RE.search(text) or DATE_RE.search(parent_text) or re.search(r"/(20\d{2})[/-]?(\d{2})[/-]?(\d{2})/", href)
        if not match:
            continue
        date_text = match.group(0)
        title = clean_text(DATE_RE.sub("", text)) or text
        title = title[:80]
        if len(title) < 8 or href in seen:
            continue
        seen.add(href)
        item = _news_item(stock, title=title, url=href, published=date_text, snippet=parent_text)
        if item:
            items.append(item)
    return items


def _generic(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or cfg.get("website")
    if not url:
        raise OfficialError("未配置官网新闻地址")
    resp = session.get(url, headers={"Referer": url}, timeout=timeout)
    resp.raise_for_status()
    return _generic_parse(response_text(resp), url, stock, final_url=resp.url), None


def _rss(session, stock, cfg, timeout, max_items):
    """Parse RSS 2.0 / Atom feeds used by some company newsrooms."""
    url = cfg.get("news_url") or cfg.get("website")
    if not url:
        raise OfficialError("未配置官网新闻地址")
    resp = session.get(url, headers={"Referer": url}, timeout=timeout)
    resp.raise_for_status()
    try:
        root = ET.fromstring(resp.content)
    except ET.ParseError as exc:
        raise OfficialError(f"RSS 解析失败: {exc}") from exc

    def local(tag: str) -> str:
        return tag.rsplit("}", 1)[-1].lower()

    def child_text(node, names: tuple[str, ...]) -> str:
        for child in list(node):
            if local(child.tag) in names:
                return clean_text("".join(child.itertext()))
        return ""

    items: list[dict[str, Any]] = []
    for entry in root.iter():
        if local(entry.tag) not in ("item", "entry"):
            continue
        title = child_text(entry, ("title",))
        href = ""
        for child in list(entry):
            if local(child.tag) == "link":
                href = (child.attrib.get("href") or "".join(child.itertext()) or "").strip()
                if href:
                    break
        date_text = child_text(entry, ("pubdate", "published", "updated", "date"))
        published: Any = date_text
        if date_text:
            try:
                published = parsedate_to_datetime(date_text)
            except (TypeError, ValueError, IndexError):
                published = date_text
        snippet = child_text(entry, ("description", "summary", "content"))[:280]
        if not title or not href:
            continue
        item = _news_item(stock, title=title, url=_absolute(resp.url, href), published=published, snippet=snippet)
        if item:
            items.append(item)
    return items[:max_items], None

def _dahua(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.dahuatech.com/cn/news"
    soup, final_url = _soup(session, url, timeout)
    items: list[dict[str, Any]] = []
    for anchor in soup.select("a[href*='/cn/news/info/']"):
        box = anchor.select_one("span.con") or anchor
        title_node = box.find("h2")
        date_node = box.select_one("p.time")
        desc_node = box.select_one("p.font")
        title = clean_text((title_node.get("title") if title_node else "") or (title_node.get_text(" ") if title_node else ""))
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        if not title or not date_text:
            continue
        item = _news_item(
            stock,
            title=title,
            url=_absolute(final_url, anchor.get("href", "").strip()),
            published=date_text,
            snippet=clean_text(desc_node.get_text(" ")) if desc_node else "",
        )
        if item:
            items.append(item)
    return items[:max_items], None


def _hcfa(session, stock, cfg, timeout, max_items):
    url = cfg.get("news_url") or "https://www.hcfa.cn/news/index/cid/10000.html"
    soup, final_url = _soup(session, url, timeout)
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for anchor in soup.select("a[href*='mp.weixin.qq.com']"):
        date_node = anchor.select_one(".time")
        title_node = anchor.select_one(".title")
        date_text = clean_text(date_node.get_text(" ")) if date_node else ""
        title = clean_text(title_node.get_text(" ")) if title_node else ""
        href = _absolute(final_url, anchor.get("href", "").strip())
        if not title or not date_text or href in seen:
            continue
        seen.add(href)
        item = _news_item(stock, title=title, url=href, published=date_text, snippet="禾川科技官网新闻中心转载的公司动态，点击查看微信公众号原文。")
        if item:
            items.append(item)
    return items[:max_items], None


def _none(session, stock, cfg, timeout, max_items):
    note = cfg.get("news_note") or "该标的暂无可自动抓取的官网新闻，请通过下方官方渠道链接查看原文与公告。"
    return [], note


ADAPTERS: dict[str, Callable[..., tuple[list[dict[str, Any]], str | None]]] = {
    "moutai": _moutai,
    "pingan": _pingan,
    "cypc": _cypc,
    "hengrui": _hengrui,
    "wanhua": _wanhua,
    "midea": _midea,
    "byd": _byd,
    "cmb": _cmb,
    "rss": _rss,
    "dahua": _dahua,
    "hcfa": _hcfa,
    "none": _none,
    "generic": _generic,
}


def fetch_official_news(session, stock: dict[str, Any], settings: dict[str, Any]) -> tuple[list[dict[str, Any]], str | None]:
    """Return (items, note). Raises on network/parse errors."""
    cfg = stock.get("official") or {}
    adapter_name = str(cfg.get("news_adapter") or "generic").lower()
    adapter = ADAPTERS.get(adapter_name, _generic)
    timeout = float(settings.get("request_timeout_seconds", 18))
    max_items = int(settings.get("official_news_count", 6))
    raw_items, note = adapter(session, stock, cfg, timeout, max_items)
    now = now_bj()
    max_age = int(cfg.get("max_age_days") or settings.get("official_news_max_age_days", 60))
    # Filter stale items, sort newest first, dedupe by URL/title.
    cleaned: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    for item in sorted(raw_items, key=lambda x: x.get("published_ts", 0), reverse=True):
        dt = parse_time_bj(item.get("published_at"))
        if not dt or not is_within_days(dt, max_age, now):
            continue
        u, t = item.get("canonical_url", ""), item.get("title", "")
        if u in seen_urls or t in seen_titles:
            continue
        seen_urls.add(u)
        seen_titles.add(t)
        cleaned.append(item)
        if len(cleaned) >= max_items:
            break
    if not cleaned and not note:
        note = "官网页面本次未发现带明确日期的可解析新闻，请点击“公司官网”查看。"
    return cleaned, note