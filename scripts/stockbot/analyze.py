"""Transparent, rule-based dedupe / classification / impact analysis and summaries."""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Any

from .models import CATEGORY_LABELS, CATEGORY_ORDER, MATERIAL_EVENT_RE, detect_event_type
from .utils import (
    clean_text, fmt_date, normalize_title, now_bj, parse_time_bj, title_similarity, truncate,
)

# Rule-based keyword lexicon. These rules only surface possible catalysts or
# risks; every judgement is labelled as analysis and tied to its source item.
POSITIVE_RULES: list[tuple[str, int, str]] = [
    (r"增持|回购|购回|回购注销|注销回购", 3, "股东增持/公司回购"),
    (r"权益分派|利润分配|分红|派息", 2, "分红回报"),
    (r"业绩预增|预增|扭亏|业绩快报.{0,12}增长|同比增长|环比增长|净利.{0,8}增长|营收.{0,8}增长|利润.{0,8}增长|超预期", 2, "业绩增长/超预期"),
    (r"中标|签订|重大合同|战略合作|签约|订单", 2, "订单/合作"),
    (r"获批|批准|上市许可|注册批准|上市申请获受理|新药|创新药|临床|医疗器械注册", 1, "产品/研发进展"),
    (r"提价|涨价|价格上调|上调价格", 2, "提价/涨价"),
    (r"股权激励|员工持股|受限制股份单位|限制性股票", 2, "股权激励"),
    (r"降准|降息|降费|减税|退税|补贴|以旧换新|政策支持|鼓励|促进|优化|放宽|扩内需|新增", 1, "政策支持/需求改善"),
    (r"创新高|历史新高|回暖|复苏|明显改善|荣获|获奖|入选|领先|排名第一|市占率第一|销量第一", 1, "经营/荣誉积极信号"),
]

NEGATIVE_RULES: list[tuple[str, int, str]] = [
    (r"减持|清仓减持", 3, "股东减持"),
    (r"业绩预减|预减|预亏|亏损|下滑|下降|同比下降|环比下降|不及预期|业绩变脸|由盈转亏|增收不增利", 2, "业绩下滑/不及预期"),
    (r"处罚|罚款|立案|调查|监管函|警示函|问询函|关注函|监管工作函|责令整改|违法违规|通报批评|公开谴责|纪律处分|市场禁入", 3, "监管处罚/立案调查"),
    (r"被诉|被起诉|被告|败诉|仲裁.*败诉|诉讼.*败诉|被执行|失信被执行人|股份.{0,6}冻结|账户.{0,6}冻结|轮候冻结", 3, "诉讼/被执行/冻结"),
    (r"违约|债务违约|逾期还款|贷款逾期|票据逾期", 3, "违约/债务逾期"),
    (r"退市|终止上市|暂停上市|风险提示|风险警示", 4, "退市/风险提示"),
    (r"终止|失败|撤回|召回|停产|事故|爆炸|安全事故|裁员|关停|破产|清算|重整", 2, "项目终止/经营事故"),
    (r"解禁|限售股解禁|质押|高比例质押|补充质押", 2, "解禁/质押压力"),
    (r"下调|降价|降价潮|库存高企|库存积压|产能过剩|需求疲软|承压|毛利率.{0,6}(?:下降|下滑)|毛利.{0,6}承压|现金流.{0,10}(?:紧张|恶化|下降|为负)", 1, "价格/供需承压"),
    (r"监管收紧|政策收紧|收紧|整治|严禁|严控|压降|限制(?:出口|进口|投资|采购|使用|销售|交易)", 1, "监管收紧/约束"),
    (r"辞职|离任|辞任", 1, "管理层变动"),
    (r"计提.{0,16}(?:资产|信用|商誉|存货)?减值|(?:资产|信用|商誉|存货)?减值准备|坏账准备|存货跌价", 2, "减值计提/资产质量"),
    (r"被动稀释|权益.{0,6}稀释|摊薄即期回报|(?:向特定对象发行|定向增发).{0,24}(?:摊薄|稀释|风险提示)|配股", 1, "股本摊薄/融资"),
    (r"对外担保|担保额度|提供担保|连带责任保证", 1, "对外担保"),
    (r"会计差错|虚假记载|误导性陈述|重大遗漏|内部控制.{0,6}缺陷|内控.{0,6}缺陷", 3, "财务/内控风险"),
    (r"留置|逮捕|刑事拘留|涉嫌.{0,8}犯罪", 4, "实控人/高管法律风险"),
    (r"评级下调|下调.{0,6}评级|目标价下调|减持评级|卖出评级|看空", 2, "机构评级下调"),
    (r"大跌|暴跌|重挫|跌停|破发|创.{0,8}新低|市值.{0,6}蒸发", 2, "市场表现承压"),
    (r"终止回购|终止增持|终止股份回购", 2, "终止回购/增持"),
]

# Traditional Chinese titles (HKEX filings) are normalised only for keyword
# matching so the displayed title stays exactly as published.
_TRAD_TO_SIMP = str.maketrans({
    "減": "减", "損": "损", "虧": "亏", "訴": "诉", "訟": "讼", "處": "处", "罰": "罚",
    "終": "终", "辭": "辞", "職": "职", "質": "质", "險": "险", "調": "调", "業": "业",
    "績": "绩", "預": "预", "購": "购", "價": "价", "評": "评", "級": "级", "債": "债",
    "務": "务", "違": "违", "約": "约", "凍": "冻", "結": "结", "執": "执", "產": "产",
    "資": "资", "會": "会", "計": "计", "報": "报", "審": "审", "議": "议", "詢": "询",
    "關": "关", "註": "注", "讓": "让", "轉": "转", "攤": "摊", "現": "现", "壓": "压",
    "風": "风", "漲": "涨", "盤": "盘", "異": "异", "動": "动", "決": "决", "紀": "纪",
    "離": "离", "權": "权", "餘": "余", "額": "额", "戶": "户", "證": "证", "營": "营",
    "銷": "销", "貸": "贷", "稅": "税", "項": "项", "實": "实", "際": "际", "東": "东",
})

WATCH_RE = re.compile(
    r"股东大会|股东会|董事会|监事会|停牌|复牌|股票交易异常波动|权益变动|人事|聘任|选举|"
    r"换届|公司章程|制度|会议决议|延期|变更|补充|澄清|说明",
    re.I,
)

# Fund-flow / ETF / intraday wrap stories often mention the stock only in passing.
NOISE_RE = re.compile(
    r"ETF|基金|盘中|涨超|跌超|主力资金|北向资金|融资融券|大宗交易|杠杆资金|概念股|板块异动|收盘|开盘|午盘|早盘|港股通|沪深股通",
    re.I,
)

POSITIVE_LABELS = {label for _, _, label in POSITIVE_RULES}
NEGATIVE_LABELS = {label for _, _, label in NEGATIVE_RULES}

BASE_IMPORTANCE = {
    "financial_report": 72,
    "announcement": 58,
    "official_news": 46,
    "media": 44,
    "policy": 54,
    "industry": 36,
    "competitor": 30,
}

BIAS_LABELS = {
    "positive": "潜在利好",
    "negative": "潜在利空",
    "watch": "待观察",
    "neutral": "中性",
}


def _match_rules(text: str, rules: list[tuple[str, int, str]]) -> tuple[int, list[str]]:
    score = 0
    labels: list[str] = []
    for pattern, weight, label in rules:
        if re.search(pattern, text, re.I):
            score += weight
            if label not in labels:
                labels.append(label)
    return score, labels


def _rule_text(text: str) -> str:
    """Normalise traditional characters and remove negated risk phrases before matching."""
    mixed = str(text or "").translate(_TRAD_TO_SIMP)
    # “不减持 / 未减持 / 终止减持”不是减持；“解除质押”不是新增质押。
    mixed = re.sub(r"(?:不|未|暂不|不再|放弃|终止|提前终止)(?:减持)", "", mixed)
    mixed = re.sub(r"(?:不|未|暂不|不再|放弃)(?:回购|增持)", "", mixed)
    mixed = re.sub(r"(?:解除|部分解除)(?:质押|股份质押)", "", mixed)
    return mixed


def negative_signal_in_title(title: str) -> bool:
    """Public helper used when screening risk-focused search results."""
    score, _ = _match_rules(_rule_text(title), NEGATIVE_RULES)
    return score > 0


def enrich_item(item: dict[str, Any]) -> dict[str, Any]:
    """Attach rule-based bias, reasons, event type and importance to an item."""
    title = item.get("title", "")
    snippet = item.get("snippet", "")
    text = _rule_text(f"{title} {snippet}")
    category = item.get("category", "")
    matched_positive: list[str] = []
    matched_negative: list[str] = []
    stock_name = str(item.get("stock_name") or "")
    # Only items that are directly about this company (or come from the company /
    # exchange itself) may be labelled as a potential catalyst or risk for it.
    direct_mention = (
        category in ("announcement", "financial_report", "official_news")
        or (bool(stock_name) and stock_name in title)
    )
    noise_item = category in ("media", "industry", "policy") and bool(NOISE_RE.search(title))
    if category == "competitor":
        score, bias = 0, "neutral"
        reason = "竞争对手动态，仅作行业参照，不直接判定为该公司利好或利空。"
        event_type = None
    elif not direct_mention:
        score, bias = 0, "neutral"
        matched_positive, matched_negative = [], []
        reason = "标题未直接提及该公司，作为行业、政策或市场背景信息展示，不直接判定为该公司利好或利空。"
        event_type = None
    elif noise_item:
        score, bias = 0, "neutral"
        matched_positive, matched_negative = [], []
        reason = "基金、ETF、盘面资金等资讯，仅作市场背景，不判定为个股方向性信号。"
        event_type = None
    else:
        pos_score, matched_positive = _match_rules(text, POSITIVE_RULES)
        neg_score, matched_negative = _match_rules(text, NEGATIVE_RULES)
        score = pos_score - neg_score
        if score > 0:
            bias = "positive"
        elif score < 0:
            bias = "negative"
        elif WATCH_RE.search(text):
            bias = "watch"
        else:
            bias = "neutral"
        labels = matched_positive + [x for x in matched_negative if x not in matched_positive]
        if labels:
            direction = {"positive": "潜在利好", "negative": "潜在利空", "watch": "待观察", "neutral": "中性"}[bias]
            reason = f"标题或摘要命中规则关键词：{'、'.join(labels)}；规则判定为{direction}线索，实际影响需结合原文与后续兑现情况。"
        elif category == "financial_report":
            reason = "定期报告/业绩公告属于重要事实信息，标题未呈现明确方向，暂按中性处理，需阅读报告原文。"
        elif bias == "watch":
            reason = "属于公司治理或待明确事项，暂不直接判定方向，建议跟踪后续公告或数据。"
        else:
            reason = "标题或摘要未命中明确的方向性规则关键词，按中性信息处理。"
        event_type = detect_event_type(title.translate(_TRAD_TO_SIMP))
        if not event_type and category in ("financial_report", "announcement") and MATERIAL_EVENT_RE.search(title):
            event_type = "重要公告"

    dt = parse_time_bj(item.get("published_at")) or now_bj()
    recency_bonus = 0
    hours_old = max(0.0, (now_bj() - dt).total_seconds() / 3600.0)
    if hours_old <= 24:
        recency_bonus = 14
    elif hours_old <= 72:
        recency_bonus = 9
    elif hours_old <= 168:
        recency_bonus = 4
    base = BASE_IMPORTANCE.get(category, 30)
    importance = base + min(abs(score), 5) * 5 + recency_bonus
    if item.get("source_type") in ("exchange", "government"):
        importance += 4
    if category == "financial_report" and item.get("report_type") in ("三季报", "半年报", "年报", "一季报"):
        importance += 4
    if category == "announcement" and event_type:
        importance += 4
    # Older items stay available in the stock card but should not crowd out today's
    # news in the daily overview.
    age_days = max(0.0, (now_bj() - dt).total_seconds() / 86400.0)
    if age_days > 7:
        importance -= min(36.0, (age_days - 7) * 0.6)
    # Direct company mentions and low-noise sources rank higher in the overview.
    if category in ("media", "industry", "policy"):
        if stock_name and stock_name in title:
            importance += 8
        else:
            importance -= 16
    if noise_item:
        importance -= 10
    if category == "competitor":
        importance = min(importance, 34)

    enriched = dict(item)
    enriched.update(
        {
            "bias": bias,
            "bias_label": BIAS_LABELS[bias],
            "impact_score": score,
            "matched_keywords": matched_positive + [x for x in matched_negative if x not in matched_positive],
            "impact_reason": reason,
            "event_type": event_type,
            "is_event": bool(category in ("announcement", "financial_report") and event_type),
            "importance": round(float(importance), 1),
            "age_days": round(age_days, 1),
        }
    )
    return enriched


def _dedupe_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Global de-dupe preferring official/high-priority sources."""
    ordered = sorted(
        items,
        key=lambda x: (
            CATEGORY_ORDER.get(x.get("category", ""), 99),
            -float(x.get("importance") or 0),
            0 if x.get("provider") in ("direct_site", "gov_policy_search") else 1,
        ),
    )
    kept: list[dict[str, Any]] = []
    for item in ordered:
        duplicate = False
        for existing in kept:
            if item.get("canonical_url") and item["canonical_url"] == existing.get("canonical_url"):
                duplicate = True
                break
            if title_similarity(item.get("title", ""), existing.get("title", "")) >= 0.8 and item.get("category") == existing.get("category"):
                duplicate = True
                break
        if not duplicate:
            kept.append(item)
    return kept


def _sort_by_time(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(items, key=lambda x: (int(x.get("published_ts") or 0), float(x.get("importance") or 0)), reverse=True)


def _format_price(value: Any) -> str:
    try:
        number = float(value)
        if abs(number) >= 1000:
            return f"{number:,.2f}"
        if abs(number) >= 100:
            return f"{number:.2f}"
        return f"{number:.3f}".rstrip("0").rstrip(".")
    except (TypeError, ValueError):
        return "—"


def _format_pct(value: Any) -> str:
    try:
        number = float(value)
        sign = "+" if number > 0 else ""
        return f"{sign}{number:.2f}%"
    except (TypeError, ValueError):
        return "—"


def build_facts_summary(quote: dict[str, Any] | None, history: list[dict[str, Any]], counts: dict[str, int], name: str) -> str:
    parts: list[str] = []
    if quote and quote.get("price") is not None:
        pct = quote.get("change_pct")
        direction = "上涨" if (pct or 0) > 0 else ("下跌" if (pct or 0) < 0 else "持平")
        stale = "（本次行情获取失败，展示最近一次成功数据）" if quote.get("stale") else ""
        currency = {"CNY": "元", "HKD": "港元", "USD": "美元"}.get(quote.get("currency"), "")
        change_amount = quote.get("change")
        if change_amount is not None:
            move_text = f"{direction} {abs(float(change_amount)):.2f} {currency}（{_format_pct(pct)}）"
        else:
            move_text = f"{direction} {abs(float(pct or 0)):.2f}%（{_format_pct(pct)}）"
        parts.append(
            f"截至 {str(quote.get('as_of') or '最新交易日').replace('T', ' ')[:16]}，{name}股价报 "
            f"{_format_price(quote.get('price'))} {currency}，较前收盘价 {_format_price(quote.get('prev_close'))} {currency} {move_text}{stale}。"
        )
        if quote.get("high") is not None and quote.get("low") is not None:
            parts.append(f"当日最高 {_format_price(quote.get('high'))}，最低 {_format_price(quote.get('low'))}。")
    else:
        parts.append("本次未获取到有效行情，且暂无历史成功数据。")

    rows = [r for r in (history or []) if r.get("close") is not None and r.get("date")]
    if rows:
        rows = sorted(rows, key=lambda r: r["date"])
        window = rows[-60:]
        hi = max(window, key=lambda r: float(r["close"]))
        lo = min(window, key=lambda r: float(r["close"]))
        first, last = window[0], window[-1]
        period_pct = (float(last["close"]) / float(first["close"]) - 1.0) * 100.0 if float(first["close"]) else 0.0
        parts.append(
            f"近 {len(window)} 个交易日收盘区间：最低 {_format_price(lo['close'])}（{lo['date']}），"
            f"最高 {_format_price(hi['close'])}（{hi['date']}），区间累计 {_format_pct(period_pct)}。"
        )

    total = sum(counts.values())
    if total:
        parts.append(
            f"当前公开信息共整理 {total} 条：公告 {counts.get('announcement', 0)} 条、财报/业绩 {counts.get('financial_report', 0)} 条、"
            f"官网新闻 {counts.get('official_news', 0)} 条、媒体报道 {counts.get('media', 0)} 条、"
            f"行业动态 {counts.get('industry', 0)} 条、政策动态 {counts.get('policy', 0)} 条、对手动态 {counts.get('competitor', 0)} 条。"
        )
    else:
        parts.append("当前暂无可用的公开资讯条目。")
    return "".join(parts)


def _factor_from_item(item: dict[str, Any], stock_name: str, stock_symbol: str, bias: str, event: dict[str, Any] | None = None) -> dict[str, Any]:
    labels = [x for x in item.get("matched_keywords", []) if x]
    if event and event.get("event_label") and event["event_label"] not in labels:
        labels.append(event["event_label"])
    label_text = "、".join(labels[:3])
    if bias == "positive":
        text = f"规则识别出「{label_text or '积极信号'}」线索，归为潜在利好；实际影响需以公告原文和后续兑现为准。"
    elif bias == "negative":
        text = f"规则识别出「{label_text or '风险信号'}」线索，归为潜在利空；影响程度需结合原文和后续进展判断。"
    elif bias == "watch":
        text = f"属于「{label_text or '待明确事项'}」，暂不直接判定方向，建议持续跟踪后续公告或经营数据。"
    else:
        text = f"重要事项：{label_text or item.get('event_type') or '公司公告'}，暂按中性事实跟踪。"
    strength_value = abs(int(item.get("impact_score") or 0)) + (2 if item.get("source_type") == "exchange" else 0)
    strength = "较强" if strength_value >= 4 else ("一般" if strength_value >= 2 else "偏弱")
    basis = {
        "id": item["id"],
        "title": item["title"],
        "source": item["source"],
        "source_site": item.get("source_site"),
        "source_group": item.get("source_group"),
        "source_group_label": item.get("source_group_label"),
        "source_page_url": item.get("source_page_url"),
        "published_at": item["published_at"],
        "url": item.get("source_page_url") or item.get("pdf_url") or item["url"],
        "category": item.get("category"),
        "category_label": item.get("category_label"),
        "competitor": item.get("competitor"),
        "date_note": item.get("date_note"),
    }
    return {
        "text": text,
        "strength": strength,
        "bias": bias,
        "stock_symbol": stock_symbol,
        "stock_name": stock_name,
        "basis": [basis],
    }


def _analysis_for_stock(stock: dict[str, Any], items: list[dict[str, Any]], events: list[dict[str, Any]]) -> dict[str, Any]:
    name, symbol = stock.get("name", ""), str(stock.get("symbol", ""))
    positive = _sort_by_time([i for i in items if i["bias"] == "positive" and i["category"] != "competitor"])
    negative = _sort_by_time([i for i in items if i["bias"] == "negative" and i["category"] != "competitor"])
    watch_items = _sort_by_time([i for i in items if i["bias"] == "watch" and i["category"] != "competitor"])
    # Prefer recent catalysts/risks: positives within 60 days, negatives within
    # 90 days (quarterly impairment / pledge filings often sit a bit older).
    # Fall back to older items only when nothing recent exists in that direction.
    positive_recent = [i for i in positive if float(i.get("age_days") or 0) <= 60]
    negative_recent = [i for i in negative if float(i.get("age_days") or 0) <= 90]
    if positive_recent:
        positive = positive_recent
    if negative_recent:
        negative = negative_recent

    pos_score = sum(min(abs(int(i.get("impact_score") or 0)), 5) for i in positive)
    neg_score = sum(min(abs(int(i.get("impact_score") or 0)), 5) for i in negative)

    factors_pos = [
        _factor_from_item(i, name, symbol, "positive")
        for i in sorted(positive, key=lambda x: (abs(int(x.get("impact_score") or 0)), float(x.get("importance") or 0)), reverse=True)[:4]
    ]
    factors_neg = [
        _factor_from_item(i, name, symbol, "negative")
        for i in sorted(negative, key=lambda x: (abs(int(x.get("impact_score") or 0)), float(x.get("importance") or 0)), reverse=True)[:4]
    ]
    watch_factor_items: list[dict[str, Any]] = []
    seen_watch_ids: set[str] = set()
    # Neutral events are useful "持续关注" items even without directional keywords.
    for event in events:
        if event.get("bias") == "neutral":
            watch_factor_items.append(event)
            seen_watch_ids.add(event["id"])
        if len(watch_factor_items) >= 3:
            break
    for item in watch_items:
        if item["id"] not in seen_watch_ids and len(watch_factor_items) < 3:
            watch_factor_items.append(item)
            seen_watch_ids.add(item["id"])
    factors_watch = [_factor_from_item(i, name, symbol, i.get("bias") if i.get("bias") in ("watch", "positive", "negative") else "neutral") for i in watch_factor_items]

    if pos_score == 0 and neg_score == 0:
        stance = "中性"
        summary = "公开信息中暂未出现可被规则明确识别的方向性信号，以事实跟踪为主，不做方向性判断。"
    elif pos_score > neg_score * 1.5:
        stance = "偏积极"
        summary = (
            f"规则模型识别出 {len(positive)} 条潜在积极线索、{len(negative)} 条潜在谨慎线索，积极线索权重更高，整体归为「偏积极」。"
            "主要依据见下方潜在利好因素；该判断只代表公开信息的倾向，不代表股价必然上涨。"
        )
    elif neg_score > pos_score * 1.5:
        stance = "偏谨慎"
        summary = (
            f"规则模型识别出 {len(positive)} 条潜在积极线索、{len(negative)} 条潜在谨慎线索，谨慎线索权重更高，整体归为「偏谨慎」。"
            "主要依据见下方潜在利空因素；该判断只代表公开信息的倾向，不代表股价必然下跌。"
        )
    else:
        stance = "多空交织"
        summary = (
            f"规则模型同时识别出 {len(positive)} 条潜在积极线索和 {len(negative)} 条潜在谨慎线索，双方权重接近，整体归为「多空交织」。"
            "建议分别核对下方利好、利空依据及原文。"
        )
    return {
        "stance": stance,
        "summary": summary,
        "positive": factors_pos,
        "negative": factors_neg,
        "watch": factors_watch,
        "disclaimer": "以上为基于公开信息标题与摘要的规则化归纳，属于分析判断，不构成投资建议，也不作为买卖指令。",
    }


def analyze_stock(stock: dict[str, Any], raw_items: list[dict[str, Any]], history: list[dict[str, Any]], quote: dict[str, Any] | None) -> dict[str, Any]:
    """Return enriched items, events, analysis, counts and factual summary for one stock."""
    enriched = [enrich_item(i) for i in raw_items]
    items = _dedupe_items(enriched)
    items = _sort_by_time(items)

    # Category caps (filings/official already bounded upstream; news bounded too).
    counts: dict[str, int] = defaultdict(int)
    for item in items:
        counts[item["category"]] += 1

    events = [
        i for i in items
        if i.get("is_event") and i.get("category") in ("announcement", "financial_report")
        and not i.get("is_stale")
    ]
    events = _sort_by_time(events)[:6]
    for event in events:
        event["event_label"] = event.get("event_type") or "重要事项"

    analysis = _analysis_for_stock(stock, items, events)
    facts = build_facts_summary(quote, history, dict(counts), stock.get("name", ""))
    return {
        "items": items,
        "events": events,
        "analysis": analysis,
        "counts": dict(counts),
        "facts_summary": facts,
        "positive_count": sum(1 for i in items if i["bias"] == "positive"),
        "negative_count": sum(1 for i in items if i["bias"] == "negative"),
        "watch_count": sum(1 for i in items if i["bias"] == "watch"),
    }


def build_overview(stocks_payload: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate top news, factors, events and stats across the watchlist."""
    all_items: list[dict[str, Any]] = []
    for stock in stocks_payload:
        for item in stock.get("items", []):
            copy = dict(item)
            copy["stock_symbol"] = stock.get("symbol")
            copy["stock_name"] = stock.get("name")
            all_items.append(copy)

    # Top news: dedupe by URL/title and limit to two items per stock for diversity.
    ranked = sorted(all_items, key=lambda x: (float(x.get("importance") or 0), int(x.get("published_ts") or 0)), reverse=True)
    recent_ranked = [x for x in ranked if float(x.get("age_days") or 0) <= 14 and not x.get("is_stale")]
    recent_ids = {x.get("id") for x in recent_ranked}
    pool = recent_ranked + [x for x in ranked if x.get("id") not in recent_ids]
    top_news: list[dict[str, Any]] = []
    per_stock: dict[str, int] = defaultdict(int)
    for item in pool:
        sym = item.get("stock_symbol", "")
        if per_stock[sym] >= 2:
            continue
        if any(
            (item.get("canonical_url") and item["canonical_url"] == t.get("canonical_url"))
            or title_similarity(item.get("title", ""), t.get("title", "")) >= 0.82
            for t in top_news
        ):
            continue
        top_news.append(item)
        per_stock[sym] += 1
        if len(top_news) >= 6:
            break
    if len(top_news) < 6:
        for item in pool:
            if any(t.get("id") == item.get("id") for t in top_news):
                continue
            top_news.append(item)
            if len(top_news) >= 6:
                break

    positive_factors: list[dict[str, Any]] = []
    negative_factors: list[dict[str, Any]] = []
    watch_factors: list[dict[str, Any]] = []
    events: list[dict[str, Any]] = []
    for stock in stocks_payload:
        analysis = stock.get("analysis") or {}
        positive_factors.extend(analysis.get("positive") or [])
        negative_factors.extend(analysis.get("negative") or [])
        watch_factors.extend(analysis.get("watch") or [])
        for event in stock.get("events") or []:
            ev = dict(event)
            ev["stock_symbol"] = stock.get("symbol")
            ev["stock_name"] = stock.get("name")
            events.append(ev)

    def factor_rank(f: dict[str, Any]) -> tuple[int, int]:
        strength_map = {"较强": 3, "一般": 2, "偏弱": 1}
        basis = (f.get("basis") or [{}])[0]
        dt = parse_time_bj(basis.get("published_at"))
        return strength_map.get(f.get("strength"), 0), int(dt.timestamp()) if dt else 0

    positive_factors.sort(key=factor_rank, reverse=True)
    negative_factors.sort(key=factor_rank, reverse=True)
    events.sort(key=lambda x: (int(x.get("published_ts") or 0), float(x.get("importance") or 0)), reverse=True)

    all_events_dedup: list[dict[str, Any]] = []
    for ev in events:
        if any(ev.get("canonical_url") == x.get("canonical_url") and ev.get("stock_symbol") == x.get("stock_symbol") for x in all_events_dedup):
            continue
        all_events_dedup.append(ev)

    category_counts: dict[str, int] = defaultdict(int)
    for item in all_items:
        category_counts[item["category"]] += 1

    bullets = []
    for idx, item in enumerate(top_news, 1):
        bullets.append(
            {
                "rank": idx,
                "id": item["id"],
                "stock_symbol": item["stock_symbol"],
                "stock_name": item["stock_name"],
                "category": item["category"],
                "category_label": CATEGORY_LABELS.get(item["category"], item["category"]),
                "bias": item["bias"],
                "bias_label": item["bias_label"],
                "title": item["title"],
                "source": item["source"],
                "source_site": item.get("source_site"),
                "source_group": item.get("source_group"),
                "source_group_label": item.get("source_group_label"),
                "source_page_url": item.get("source_page_url"),
                "published_at": item["published_at"],
                "url": item.get("source_page_url") or item["url"],
                "original_url": item["url"],
                "pdf_url": item.get("pdf_url"),
                "importance": item["importance"],
            }
        )

    holding_count = sum(1 for s in stocks_payload if s.get("role") == "holding")
    tracking_count = len(stocks_payload) - holding_count
    stats = {
        "watch_count": len(stocks_payload),
        "holding_count": holding_count,
        "tracking_count": tracking_count,
        "total_items": len(all_items),
        "by_category": dict(category_counts),
        "positive_factors": len(positive_factors),
        "negative_factors": len(negative_factors),
        "events": len(all_events_dedup),
    }
    return {
        "daily_summary": {
            "headline": f"今日共整理 {len(all_items)} 条公开信息：持仓 {holding_count} 只、择机跟踪 {tracking_count} 只，以下为综合关注度最高的要点",
            "bullets": bullets,
        },
        "top_news": top_news,
        "positive_factors": positive_factors[:12],
        "negative_factors": negative_factors[:12],
        "watch_factors": watch_factors[:6],
        "events": all_events_dedup[:10],
        "stats": stats,
    }


def build_industry_groups(stocks_payload: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for stock in stocks_payload:
        config = stock.get("_config") or {}
        key = clean_text(config.get("industry_group") or config.get("industry") or "其他")
        group = groups.setdefault(
            key,
            {"key": key, "name": key, "stocks": [], "news": [], "policies": [], "competitors": []},
        )
        group["stocks"].append(
            {
                "symbol": stock["symbol"],
                "name": stock["name"],
                "role": stock.get("role") or "watch",
                "role_label": stock.get("role_label") or "",
                "industry": config.get("industry", ""),
                "profile": config.get("profile", ""),
            }
        )
        for item in stock.get("items", []):
            copy = dict(item)
            copy["stock_symbol"] = stock["symbol"]
            copy["stock_name"] = stock["name"]
            cat = copy.get("category")
            if cat == "industry":
                group["news"].append(copy)
            elif cat == "policy":
                group["policies"].append(copy)
            elif cat == "competitor":
                group["competitors"].append(copy)
    result: list[dict[str, Any]] = []
    for group in groups.values():
        for field in ("news", "policies", "competitors"):
            seen: set[str] = set()
            unique: list[dict[str, Any]] = []
            for item in sorted(group[field], key=lambda x: (float(x.get("importance") or 0), int(x.get("published_ts") or 0)), reverse=True):
                url = item.get("canonical_url") or item.get("id")
                if url in seen:
                    continue
                seen.add(url)
                unique.append(item)
            group[field] = unique[:12]
        result.append(group)
    return result