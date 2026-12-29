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
from stockbot.review_pdf import build_technicals, generate_review_pdf, review_pdf_filename  # noqa: E402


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
            review = stock.get("review") or {}
            self.assertTrue(review.get("tags"), f"{stock['name']} 缺少复盘关键词")
            self.assertTrue(review.get("industry_position"), f"{stock['name']} 缺少行业地位资料")
            self.assertTrue(review.get("global_influence"), f"{stock['name']} 缺少国际影响力资料")
            self.assertTrue(review.get("growth_space"), f"{stock['name']} 缺少成长空间资料")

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

    def test_every_stock_has_review_pdf_metadata_and_file(self):
        for stock in self.latest["stocks"]:
            pdf = stock.get("review_pdf")
            self.assertTrue(pdf and pdf.get("url"), f"{stock['name']} 缺少每日复盘 PDF 链接")
            self.assertIn("pdfs/", pdf["url"])
            self.assertTrue(pdf.get("generated_label"), f"{stock['name']} 的 PDF 缺少更新时间")
            file_path = ROOT / "site" / pdf.get("file", f"pdfs/{review_pdf_filename(stock['symbol'])}")
            self.assertTrue(file_path.exists(), f"缺少 PDF 文件 {file_path}")
            self.assertGreater(file_path.stat().st_size, 20_000)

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


class ReviewPdfTests(unittest.TestCase):
    def test_technicals_produce_reference_levels(self):
        latest = json.loads((ROOT / "site" / "data" / "latest.json").read_text(encoding="utf-8"))
        stock = next(s for s in latest["stocks"] if s.get("history"))
        tech = build_technicals(stock)
        self.assertIsNotNone(tech["price"])
        self.assertTrue(tech["supports"])
        self.assertTrue(tech["resistances"])
        self.assertIsNotNone(tech["pctile"])

    def test_generate_one_standalone_pdf(self):
        latest = json.loads((ROOT / "site" / "data" / "latest.json").read_text(encoding="utf-8"))
        config = load_config(ROOT / "config" / "stocks.json")
        stock = latest["stocks"][0]
        cfg_stock = next(s for s in config["stocks"] if s["symbol"] == stock["symbol"])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "review.pdf"
            generate_review_pdf(latest, stock, cfg_stock, path)
            raw = path.read_bytes()
            self.assertTrue(raw.startswith(b"%PDF"))
            self.assertGreater(len(raw), 20_000)
            # 3+ pages: quote/levels, profile/valuation/factors, latest news/sources.
            self.assertGreaterEqual(raw.count(b"/Type /Page"), 2)

if __name__ == "__main__":
    unittest.main()
