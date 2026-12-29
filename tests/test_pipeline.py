"""Regression tests for the data pipeline and the published snapshot.

Run with:
    python -m unittest discover -s tests -v
"""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

from stockbot.analyze import enrich_item  # noqa: E402
from stockbot.build import audit_snapshot, load_config  # noqa: E402
from stockbot.filings import _is_risk_announcement_title  # noqa: E402
from stockbot.models import make_item  # noqa: E402
from stockbot.source_catalog import SOURCE_GROUPS, classify_source  # noqa: E402


def _item(**overrides):
    base = {
        "id": "test-1",
        "title": "测试公告",
        "url": "https://example.com/a",
        "source": "测试来源",
        "published_at": "2026-12-29T10:00:00+08:00",
        "category": "announcement",
        "stock_name": "测试公司",
        "snippet": "",
    }
    base.update(overrides)
    return base


class ConfigTests(unittest.TestCase):
    def test_default_config_is_valid(self):
        config = load_config(ROOT / "config" / "stocks.json")
        self.assertGreaterEqual(len(config["stocks"]), 1)
        symbols = {s["symbol"] for s in config["stocks"]}
        for expected in ("02228", "300953", "688787", "688320", "159530", "688114", "002236"):
            self.assertIn(expected, symbols)
        self.assertEqual(sum(1 for s in config["stocks"] if s.get("role") == "holding"), 5)
        self.assertEqual(sum(1 for s in config["stocks"] if s.get("role") == "tracking"), 2)
        for stock in config["stocks"]:
            self.assertTrue(stock.get("name"))
            self.assertTrue(stock.get("market"))
            self.assertTrue(stock.get("industry"))
            self.assertTrue(stock.get("media_queries"))
            self.assertTrue(stock.get("official", {}).get("website"))
            self.assertIn(stock.get("role"), {"holding", "tracking"})

    def test_duplicate_symbol_is_rejected(self):
        original = json.loads((ROOT / "config" / "stocks.json").read_text(encoding="utf-8"))
        broken = copy.deepcopy(original)
        broken["stocks"].append(copy.deepcopy(broken["stocks"][0]))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "stocks.json"
            path.write_text(json.dumps(broken, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_config(path)

    def test_missing_required_field_is_rejected(self):
        original = json.loads((ROOT / "config" / "stocks.json").read_text(encoding="utf-8"))
        broken = copy.deepcopy(original)
        broken["stocks"][0].pop("name")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "stocks.json"
            path.write_text(json.dumps(broken, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(ValueError):
                load_config(path)


class SourceTaxonomyTests(unittest.TestCase):
    def test_reference_sites_map_to_expected_groups(self):
        cases = [
            ("证监会官网", "https://www.csrc.gov.cn/csrc/c100028/c1/content.shtml", "official", "证监会官网"),
            ("上交所", "https://www.sse.com.cn/aboutus/mediacenter/hotandd/c/c_1.shtml", "official", "上交所"),
            ("深交所", "https://www.szse.cn/aboutus/trends/news/t1.html", "official", "深交所"),
            ("北交所", "https://www.bse.cn/important_news/1.html", "official", "北交所"),
            ("巨潮资讯网", "https://static.cninfo.com.cn/finalpage/2026-12-29/1.PDF", "official", "巨潮资讯网"),
            ("中国投资者网", "https://www.investor.org.cn/zczx/qwzx/zjhfb/1.shtml", "official", "中国投资者网"),
            ("中国政府网", "https://www.gov.cn/zhengce/1.html", "official", "中国政府网·部委"),
            ("中证网", "https://www.cs.com.cn/qs/2026/12/29/detail_1.html", "professional", "中证网"),
            ("上海证券报·中国证券网", "https://www.cnstock.com/commonDetail/1", "professional", "上海证券报·中国证券网"),
            ("证券时报网", "https://www.stcn.com/article/detail/1.html", "professional", "证券时报网"),
            ("财联社", "https://www.cls.cn/detail/1", "fast", "财联社"),
            ("第一财经", "https://www.yicai.com/news/1.html", "fast", "第一财经"),
            ("每日经济新闻", "https://www.nbd.com.cn/articles/2026-12-29/1.html", "fast", "每日经济新闻"),
        ]
        for source, url, group, site in cases:
            got_group, got_site, home = classify_source(source, url)
            self.assertEqual((got_group, got_site), (group, site), source)
            self.assertTrue(home.startswith(("http://", "https://")), source)

    def test_eastmoney_reprint_uses_named_outlet_not_host(self):
        group, site, _ = classify_source("证券时报网", "https://finance.eastmoney.com/a/202612291234.html")
        self.assertEqual((group, site), ("professional", "证券时报网"))
        group, site, _ = classify_source("21世纪经济报道", "https://finance.eastmoney.com/a/202612291234.html")
        self.assertEqual((group, site), ("fast", "其他财经媒体"))

    def test_company_official_news_has_its_own_group(self):
        group, site, home = classify_source("大华股份官网", "https://www.dahuatech.com/news/1.html", "official_news")
        self.assertEqual((group, site), ("company", "公司官网"))
        self.assertTrue(home.startswith("https://www.dahuatech.com"))

    def test_make_item_adds_source_fields_and_keeps_detail_page(self):
        stock = {"symbol": "300953", "name": "震裕科技"}
        item = make_item(
            stock=stock, category="announcement", title="测试公告", url="https://static.cninfo.com.cn/finalpage/2026-12-29/1.PDF",
            source="巨潮资讯网", published_at="2026-12-29 10:00",
            extra={"official_detail_url": "https://www.cninfo.com.cn/new/disclosure/detail?announcementId=1"},
        )
        self.assertEqual(item["source_group"], "official")
        self.assertEqual(item["source_site"], "巨潮资讯网")
        self.assertEqual(item["source_group_label"], SOURCE_GROUPS["official"]["label"])
        self.assertEqual(item["source_page_url"], "https://www.cninfo.com.cn/new/disclosure/detail?announcementId=1")
        self.assertTrue(item["source_home"].startswith("http://www.cninfo.com.cn"))


class RuleAnalysisTests(unittest.TestCase):
    def test_buyback_announcement_is_positive(self):
        item = enrich_item(_item(title="测试公司关于以集中竞价交易方式回购股份的预案"))
        self.assertEqual(item["bias"], "positive")
        self.assertIn("股东增持/公司回购", item["matched_keywords"])
        self.assertTrue(item["bias_label"])

    def test_restricted_stock_unit_is_incentive_not_restriction(self):
        item = enrich_item(_item(title="H股公告-根据2026年H股股份计划授出受限制股份单位"))
        self.assertEqual(item["bias"], "positive")
        self.assertIn("股权激励", item["matched_keywords"])

    def test_share_reduction_and_plant_shutdown_are_negative(self):
        reduction = enrich_item(_item(title="测试公司关于持股5%以上股东减持股份的公告"))
        self.assertEqual(reduction["bias"], "negative")
        self.assertIn("股东减持", reduction["matched_keywords"])
        shutdown = enrich_item(_item(title="测试公司关于装置停产检修的公告"))
        self.assertEqual(shutdown["bias"], "negative")
        self.assertIn("项目终止/经营事故", shutdown["matched_keywords"])

    def test_impairment_and_pledge_are_negative(self):
        impairment = enrich_item(_item(title="海天瑞声关于2026年第三季度计提资产减值准备的公告"))
        self.assertEqual(impairment["bias"], "negative")
        self.assertIn("减值计提/资产质量", impairment["matched_keywords"])
        pledge = enrich_item(_item(title="关于控股股东、实际控制人部分股份质押的公告"))
        self.assertEqual(pledge["bias"], "negative")
        self.assertIn("解禁/质押压力", pledge["matched_keywords"])
        guarantee = enrich_item(_item(title="关于为子公司提供担保的进展公告"))
        self.assertEqual(guarantee["bias"], "negative")
        self.assertIn("对外担保", guarantee["matched_keywords"])

    def test_negated_risk_phrases_do_not_trigger_negative_bias(self):
        for title in (
            "关于公司董事、高级管理人员自愿承诺不减持公司股份的公告",
            "关于控股股东部分股份解除质押的公告",
        ):
            item = enrich_item(_item(title=title))
            self.assertEqual(item["bias"], "neutral", title)
            self.assertEqual(item["matched_keywords"], [], title)

    def test_traditional_hk_titles_are_matched(self):
        buyback = enrich_item(_item(title="翌日披露報表｜翌日披露報表 - [股份購回]", category="announcement", stock_name="晶泰控股"))
        self.assertEqual(buyback["bias"], "positive")
        self.assertIn("股东增持/公司回购", buyback["matched_keywords"])
        loss = enrich_item(_item(title="盈利警告 預期虧損及計提資產減值", category="announcement", stock_name="晶泰控股"))
        self.assertEqual(loss["bias"], "negative")

    def test_risk_scan_title_filter(self):
        self.assertTrue(_is_risk_announcement_title("海天瑞声关于2026年第三季度计提资产减值准备的公告"))
        self.assertTrue(_is_risk_announcement_title("关于控股股东部分股份解除质押及质押的公告"))
        self.assertFalse(_is_risk_announcement_title("关于控股股东部分股份解除质押的公告"))
        self.assertFalse(_is_risk_announcement_title("关于公司董事、高级管理人员自愿承诺不减持公司股份的公告"))
        self.assertFalse(_is_risk_announcement_title("关于签订募集资金三方监管协议的公告"))

    def test_generic_achievement_words_do_not_trigger_positive_bias(self):
        item = enrich_item(_item(title="某行业大会召开，专家分享高质量发展经验", category="media"))
        self.assertEqual(item["bias"], "neutral")
        self.assertNotIn("经营/荣誉积极信号", item["matched_keywords"])

    def test_industry_news_without_direct_company_mention_stays_neutral(self):
        item = enrich_item(
            _item(
                title="白酒行业回暖，多家酒企推进渠道改革",
                category="industry",
                stock_name="贵州茅台",
            )
        )
        self.assertEqual(item["bias"], "neutral")
        self.assertEqual(item["matched_keywords"], [])
        self.assertIn("未直接提及", item["impact_reason"])

    def test_media_news_with_direct_company_mention_can_be_scored(self):
        item = enrich_item(
            _item(
                title="贵州茅台发布中期分红方案，拟派发现金红利",
                category="media",
                stock_name="贵州茅台",
            )
        )
        self.assertEqual(item["bias"], "positive")
        self.assertIn("分红回报", item["matched_keywords"])

    def test_etf_noise_stays_neutral_even_when_company_is_mentioned(self):
        item = enrich_item(
            _item(
                title="红利ETF盘中上涨，贵州茅台、美的集团领涨",
                category="media",
                stock_name="贵州茅台",
            )
        )
        self.assertEqual(item["bias"], "neutral")
        self.assertIn("基金、ETF", item["impact_reason"])

    def test_competitor_news_never_judged_for_target_company(self):
        item = enrich_item(
            _item(
                title="五粮液发布回购股份公告",
                category="competitor",
                stock_name="贵州茅台",
                competitor_name="五粮液",
            )
        )
        self.assertEqual(item["bias"], "neutral")
        self.assertEqual(item["matched_keywords"], [])

    def test_every_rule_judgement_has_reason(self):
        item = enrich_item(_item(title="测试公司关于回购股份的公告"))
        self.assertTrue(item["impact_reason"])
        self.assertIn(item["bias"], {"positive", "negative", "watch", "neutral"})
        self.assertGreater(item["importance"], 0)


class PublishedSnapshotTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.latest_path = ROOT / "site" / "data" / "latest.json"
        cls.index_path = ROOT / "site" / "data" / "index.json"
        if not cls.latest_path.exists():
            raise unittest.SkipTest("site/data/latest.json 尚未生成")
        cls.latest = json.loads(cls.latest_path.read_text(encoding="utf-8"))

    def test_snapshot_passes_audit(self):
        self.assertEqual(audit_snapshot(self.latest), [])

    def test_snapshot_has_expected_sections(self):
        data = self.latest
        for key in (
            "report_date",
            "generated_at",
            "status",
            "overview",
            "stocks",
            "industry_groups",
            "disclaimer",
        ):
            self.assertIn(key, data)
        self.assertGreaterEqual(len(data["stocks"]), 1)
        self.assertGreaterEqual(len(data["industry_groups"]), 1)
        self.assertIn(data["run"]["status"], {"ok", "partial", "failed"})

    def test_every_news_item_has_source_time_and_link(self):
        for stock in self.latest["stocks"]:
            self.assertTrue(stock["items"], f"{stock['name']} 不应没有资讯")
            for item in stock["items"]:
                for field in ("title", "url", "source", "published_at", "category", "bias", "bias_label"):
                    self.assertTrue(item.get(field), f"{stock['name']} 条目缺少 {field}")
                self.assertTrue(
                    item["url"].startswith("http://") or item["url"].startswith("https://"),
                    f"原文链接格式异常: {item['url']}",
                )
                for field in ("source_group", "source_group_label", "source_site", "source_page_url"):
                    self.assertTrue(item.get(field), f"{stock['name']} 条目缺少 {field}")
                self.assertIn(item["source_group"], SOURCE_GROUPS)
                self.assertTrue(
                    item["source_page_url"].startswith("http://") or item["source_page_url"].startswith("https://"),
                    f"来源页面链接格式异常: {item['source_page_url']}",
                )

    def test_snapshot_has_multiple_source_groups_and_sites(self):
        groups = set()
        sites = set()
        for stock in self.latest["stocks"]:
            for item in stock["items"]:
                groups.add(item["source_group"])
                sites.add(item["source_site"])
        self.assertGreaterEqual(len(groups), 3, f"来源分组过少: {groups}")
        self.assertGreaterEqual(len(sites), 6, f"具体来源过少: {sites}")
        self.assertIn("official", groups)
        self.assertIn("professional", groups)

    def test_bias_labels_match_bias(self):
        mapping = {
            "positive": "潜在利好",
            "negative": "潜在利空",
            "watch": "待观察",
            "neutral": "中性",
        }
        for stock in self.latest["stocks"]:
            for item in stock["items"]:
                self.assertEqual(item["bias_label"], mapping[item["bias"]])

    def test_index_points_to_existing_history_files(self):
        if not self.index_path.exists():
            self.skipTest("index.json 尚未生成")
        index = json.loads(self.index_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(index["total"], 1)
        for entry in index["entries"]:
            history_file = ROOT / "site" / "data" / entry["file"]
            self.assertTrue(history_file.exists(), f"缺少历史报告 {entry['file']}")

    def test_disclaimer_has_no_buy_sell_direction(self):
        self.assertIn("不构成投资建议", self.latest["disclaimer"])
        for stock in self.latest["stocks"]:
            self.assertIn("不构成投资建议", stock["analysis"]["disclaimer"])


if __name__ == "__main__":
    unittest.main()
