#!/usr/bin/env python3
"""Entry point for the daily data update.

Usage:
    python scripts/update.py
    python scripts/update.py --config config/stocks.json --site-dir site
"""
from __future__ import annotations

import argparse
import sys
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts"))

from stockbot.build import (  # noqa: E402
    audit_snapshot, collect_snapshot, load_config, save_snapshot,
)
from stockbot.review_pdf import generate_all_review_pdfs  # noqa: E402
from stockbot.utils import now_bj  # noqa: E402


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="收集真实公开信息并生成每日股票资讯报告")
    parser.add_argument("--config", default=str(ROOT / "config" / "stocks.json"), help="股票配置文件路径")
    parser.add_argument("--site-dir", default=str(ROOT / "site"), help="静态网站目录（数据写入其 data/ 子目录）")
    parser.add_argument("--strict-audit", action="store_true", help="数据质检发现问题时以非零状态退出")
    parser.add_argument("--quiet", action="store_true", help="只输出最终摘要")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    config_path = Path(args.config)
    site_dir = Path(args.site_dir)
    logger = (lambda *a, **k: None) if args.quiet else (lambda *a, **k: print(*a, **k, flush=True))

    try:
        config = load_config(config_path)
    except Exception as exc:  # noqa: BLE001
        print(f"[配置错误] {exc}", file=sys.stderr)
        return 2

    now = now_bj()
    print(f"[瞰·清] 开始更新：{now.strftime('%Y-%m-%d %H:%M:%S %Z')}（北京时间）", flush=True)
    try:
        snapshot, result = collect_snapshot(config, site_dir, now=now, logger=logger)
        pdf_count = 0
        if result["mode"] == "updated":
            # Per-stock standalone PDFs are generated from the fresh snapshot and
            # their metadata is attached before latest.json / history are written.
            try:
                pdf_map = generate_all_review_pdfs(snapshot, site_dir, config, logger=logger)
                pdf_count = len(pdf_map)
            except Exception:  # noqa: BLE001
                print("[瞰·清] 个股复盘 PDF 生成失败，本次网站更新继续（页面不会出现失效的 PDF 链接）：", file=sys.stderr)
                traceback.print_exc()
                for item in snapshot.get("stocks") or []:
                    item.pop("review_pdf", None)
        index = save_snapshot(snapshot, site_dir, config, mode=result["mode"], now=now)
    except Exception:  # noqa: BLE001
        print("[瞰·清] 更新过程出现未处理异常：", file=sys.stderr)
        traceback.print_exc()
        return 1

    problems = audit_snapshot(snapshot)
    run = snapshot.get("run") or {}
    status = snapshot.get("status") or {}
    stocks = snapshot.get("stocks") or []
    total_items = ((snapshot.get("overview") or {}).get("stats") or {}).get("total_items", 0)
    print(
        f"[瞰·清] 完成：报告日期 {snapshot.get('report_date')}，状态 {run.get('status')}，"
        f"股票 {len(stocks)} 只，个股复盘 PDF {pdf_count} 份，资讯 {total_items} 条，问题 {len(status.get('issues') or [])} 项，"
        f"历史日报 {index.get('total', 0)} 期",
        flush=True,
    )
    if problems:
        print(f"[瞰·清] 数据质检提示 {len(problems)} 项：", flush=True)
        for problem in problems[:10]:
            print("  -", problem, flush=True)
        if args.strict_audit:
            return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())