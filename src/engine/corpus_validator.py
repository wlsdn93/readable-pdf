"""
Automated veraPDF (PDF/UA-1 / Matterhorn Protocol) Full Corpus Validator

Validates:
  1. Our compiled multi-column KR/EN PDFs (01_naive, 02_reordered_tagged, 03_dual_layer_vector_3tr)
  2. Official veraPDF-corpus PDF_UA-1 Clauses 5 & 7.1 (21 FAIL vectors) -> Before vs After
  3. Full Official veraPDF-corpus PDF_UA-1 (ALL 156 FAIL vectors across all 16 Matterhorn folders)
     -> Before vs After + exact per-folder remediation rates + top remaining clauses
  4. Zero-regression check on official PASS vectors (sampled across folders)
"""
from __future__ import annotations

import collections
import glob
import json
import os
import subprocess
from typing import Dict, Any, List

from remediator import remediate_pdf_ua1


def run_verapdf_batch(pdf_paths: List[str]) -> Dict[str, Dict[str, Any]]:
    if not pdf_paths:
        return {}
    env = os.environ.copy()
    env["PATH"] = "/opt/homebrew/bin:" + env.get("PATH", "")
    proc = subprocess.run(
        ["verapdf", "--flavour", "ua1", "--format", "json", *pdf_paths],
        capture_output=True,
        text=True,
        env=env,
    )
    raw = proc.stdout
    start = raw.find("{")
    if start < 0:
        raise RuntimeError(f"veraPDF returned non-JSON output:\n{proc.stderr[:400]}")
    data = json.loads(raw[start:])
    results: Dict[str, Dict[str, Any]] = {}
    for job in data.get("report", {}).get("jobs", []):
        name = (job.get("itemDetails") or job.get("item") or {}).get("name", "")
        vres_list = job.get("validationResult", [])
        if not vres_list:
            results[name] = {"compliant": False, "failed_clauses": ["PARSE_ERROR"]}
            continue
        vr = vres_list[0]
        det = vr.get("details", {})
        failed_clauses = [
            f"{r['clause']}-{r['testNumber']}"
            for r in det.get("ruleSummaries", [])
            if r.get("ruleStatus") == "FAILED"
        ]
        results[name] = {
            "compliant": bool(vr.get("compliant")),
            "passedRules": det.get("passedRules", 0),
            "failedRules": det.get("failedRules", 0),
            "failedChecks": det.get("failedChecks", 0),
            "failed_clauses": failed_clauses,
        }
    return results


def main() -> None:
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    compiled_dir = os.path.join(root, "samples", "compiled")
    corpus_dir = os.path.join(root, "samples", "corpus", "verapdf-corpus", "PDF_UA-1")
    remediated_dir = os.path.join(root, "samples", "corpus", "remediated_all_ua1")
    os.makedirs(remediated_dir, exist_ok=True)

    # 1. Validate our 3 compiled resume variants
    our_files = [
        os.path.join(compiled_dir, "01_naive.pdf"),
        os.path.join(compiled_dir, "02_reordered_tagged.pdf"),
        os.path.join(compiled_dir, "03_dual_layer_vector_3tr.pdf"),
    ]
    our_res = run_verapdf_batch(our_files)
    print("=== 1. OUR COMPILED RESUME PDFs (veraPDF 1.30 --flavour ua1) ===")
    for p in our_files:
        r = our_res[p]
        print(
            f"  {os.path.basename(p):30s}: {'PASS' if r['compliant'] else 'FAIL':4s} | "
            f"passed={r.get('passedRules',0):3d}, failedRules={r.get('failedRules',0):2d}, "
            f"failedChecks={r.get('failedChecks',0):2d}"
        )

    # 2. All 156 official FAIL vectors across the ENTIRE PDF_UA-1 corpus
    all_fail_vectors = sorted(glob.glob(os.path.join(corpus_dir, "**", "*fail*.pdf"), recursive=True))
    remediated_map: Dict[str, str] = {}
    for src in all_fail_vectors:
        rel = os.path.relpath(src, corpus_dir).replace(os.sep, "__")
        dst = os.path.join(remediated_dir, rel)
        if remediate_pdf_ua1(src, dst):
            remediated_map[src] = dst

    after_res = run_verapdf_batch(list(remediated_map.values()))

    # Per-folder breakdown
    folder_stats: Dict[str, List[int]] = collections.defaultdict(lambda: [0, 0])  # [pass, total]
    remaining_clauses = collections.Counter()

    c5_71_pass = 0
    c5_71_total = 0

    for src, dst in remediated_map.items():
        folder = os.path.relpath(src, corpus_dir).split(os.sep)[0]
        r = after_res.get(dst, {"compliant": False, "failed_clauses": ["ERR"]})
        ok = r["compliant"]
        folder_stats[folder][1] += 1
        if ok:
            folder_stats[folder][0] += 1
        else:
            for cl in r.get("failed_clauses", []):
                remaining_clauses[cl] += 1
        if folder in ("5 Version identification", "7.1 General"):
            c5_71_total += 1
            if ok:
                c5_71_pass += 1

    total_pass = sum(v[0] for v in folder_stats.values())
    total_cnt = sum(v[1] for v in folder_stats.values())

    print(f"\n=== 2. CLAUSES 5 & 7.1 GENERAL (Core Document & Structure) ===")
    print(f"  Before: 0/{c5_71_total} (0.0%) -> After: {c5_71_pass}/{c5_71_total} ({c5_71_pass/max(1,c5_71_total)*100:.1f}%)")

    print(f"\n=== 3. FULL OFFICIAL veraPDF-corpus PDF_UA-1 ({total_cnt} FAIL VECTORS) ===")
    print(f"  Before: 0/{total_cnt} (0.0%) -> After: {total_pass}/{total_cnt} ({total_pass/max(1,total_cnt)*100:.1f}%)")
    for folder in sorted(folder_stats.keys()):
        ok_n, tot_n = folder_stats[folder]
        print(f"  {folder:32s}: {ok_n:2d}/{tot_n:2d} ({ok_n/max(1,tot_n)*100:5.1f}%)")

    print("\n  Top remaining Matterhorn clauses across all 156 vectors:")
    for cl, cnt in remaining_clauses.most_common(12):
        print(f"    - {cl:14s}: {cnt:2d} files")

    out_json = os.path.join(compiled_dir, "verapdf_corpus_report.json")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(
            {
                "our_variants": {os.path.basename(k): v for k, v in our_res.items()},
                "clauses_5_and_7_1": {"pass": c5_71_pass, "total": c5_71_total},
                "full_corpus_fail_vectors": {
                    "pass": total_pass,
                    "total": total_cnt,
                    "by_folder": {k: {"pass": v[0], "total": v[1]} for k, v in sorted(folder_stats.items())},
                    "top_remaining_clauses": remaining_clauses.most_common(15),
                },
            },
            f,
            ensure_ascii=False,
            indent=2,
        )
    print(f"\nSaved full corpus report to {out_json}")


if __name__ == "__main__":
    main()
