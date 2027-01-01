"""
Multi-Parser, 0px Visual Diff, and Korean CID Subset Benchmark

Compares 01_naive.pdf, 02_reordered_tagged.pdf, and 03_dual_layer_vector_3tr.pdf across:
  - Apple PDFKit (macOS native via Swift)
  - pypdf (stream-order parser)
  - pdfminer.six (layout-analysis parser)
  - PyMuPDF (MuPDF engine)
Measures:
  - Column interleaving / reading order correctness
  - Visual skill bar alt-text extraction (3 Tr vs /ActualText)
  - Footer pollution (Vector path vs /Artifact)
  - Pixel-exact visual rendering diff at 150 DPI (body region & full page)
  - Korean CIDFontType2 + ToUnicode subset file size overhead
"""
from __future__ import annotations

import json
import os
import subprocess
from typing import Dict, Any

import numpy as np
import pymupdf
import pypdf
from pdfminer.high_level import extract_text as pdfminer_extract_text


SWIFT_PDFKIT_SCRIPT = r"""
import PDFKit
import Foundation

let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
guard let doc = PDFDocument(url: url), let page = doc.page(at: 0) else {
    fputs("Failed to open PDF\n", stderr)
    exit(1)
}
print(page.string ?? "")
"""


def extract_apple_pdfkit(pdf_path: str) -> str:
    proc = subprocess.run(
        ["swift", "-module-cache-path", "/tmp/swift-cache", "-e", SWIFT_PDFKIT_SCRIPT, pdf_path],
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def extract_all_parsers(pdf_path: str) -> Dict[str, str]:
    # 1. PyMuPDF
    doc = pymupdf.open(pdf_path)
    mupdf_txt = doc[0].get_text("text").strip()
    doc.close()

    # 2. pypdf
    reader = pypdf.PdfReader(pdf_path)
    pypdf_txt = (reader.pages[0].extract_text() or "").strip()

    # 3. pdfminer.six
    miner_txt = (pdfminer_extract_text(pdf_path) or "").strip()

    # 4. Apple PDFKit
    pdfkit_txt = extract_apple_pdfkit(pdf_path)

    return {
        "Apple PDFKit": pdfkit_txt,
        "pypdf": pypdf_txt,
        "pdfminer.six": miner_txt,
        "PyMuPDF": mupdf_txt,
    }


def evaluate_extraction(text: str) -> Dict[str, Any]:
    """Score an extracted text string on 3 concrete criteria."""
    # 1. Column separation: all main-column anchors should appear before sidebar anchors, OR
    #    at least main-column items must not be interleaved with sidebar items.
    main_anchors = ["김민지", "SUMMARY", "EXPERIENCE", "Acme Corp", "Studio Mono", "EDUCATION"]
    side_anchors = ["CONTACT", "minji@example.com", "SKILLS", "Figma", "LANGUAGES", "CERTIFICATIONS"]

    main_pos = [text.find(a) for a in main_anchors if a in text]
    side_pos = [text.find(a) for a in side_anchors if a in text]

    if main_pos and side_pos:
        main_min, main_max = min(main_pos), max(main_pos)
        side_min, side_max = min(side_pos), max(side_pos)
        # Non-overlapping intervals means zero column interleaving!
        no_interleave = (main_max < side_min) or (side_max < main_min)
    else:
        no_interleave = False

    # 2. Skill bar alt text present
    has_skill_alt = ("4/5" in text) and ("5/5" in text)

    # 3. Footer contamination
    has_footer_pollution = any(tok in text for tok in ["Page 1 of 1", "Confidential Resume", "포트폴리오 2026"])

    return {
        "no_interleave": no_interleave,
        "has_skill_alt": has_skill_alt,
        "footer_clean": not has_footer_pollution,
        "char_count": len(text),
    }


def render_rgb_array(pdf_path: str, dpi: int = 150) -> np.ndarray:
    doc = pymupdf.open(pdf_path)
    pix = doc[0].get_pixmap(dpi=dpi, alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3).copy()
    doc.close()
    return arr


def pixel_diff_stats(ref_arr: np.ndarray, cmp_pdf: str, dpi: int = 150) -> Dict[str, Any]:
    a = ref_arr
    b = render_rgb_array(cmp_pdf, dpi=dpi)
    assert a.shape == b.shape, f"Shape mismatch: {a.shape} vs {b.shape}"
    diff = np.abs(a.astype(np.int16) - b.astype(np.int16))
    per_pixel_max = diff.max(axis=2)

    total_px = a.shape[0] * a.shape[1]
    nonzero_px = int(np.count_nonzero(per_pixel_max > 0))
    # Split body (top 92%) vs footer band (bottom 8%)
    split_y = int(a.shape[0] * 0.92)
    body_nonzero_px = int(np.count_nonzero(per_pixel_max[:split_y, :] > 0))
    footer_nonzero_px = int(np.count_nonzero(per_pixel_max[split_y:, :] > 0))
    max_channel_delta = int(per_pixel_max.max())

    return {
        "dpi": dpi,
        "resolution": f"{a.shape[1]}x{a.shape[0]}",
        "total_pixels": total_px,
        "diff_pixels_total": nonzero_px,
        "diff_pixels_body": body_nonzero_px,
        "diff_pixels_footer": footer_nonzero_px,
        "max_channel_delta": max_channel_delta,
        "exact_0px": nonzero_px == 0,
    }


def inspect_font_streams(pdf_path: str) -> Dict[str, Any]:
    doc = pymupdf.open(pdf_path)
    fonts = doc[0].get_fonts(full=True)
    font_info = []
    for f in fonts:
        xref, _, ftype, basefont, name = f[:5]
        font_info.append({"xref": xref, "type": ftype, "basefont": basefont, "name": name})
    doc.close()
    return {
        "file_bytes": os.path.getsize(pdf_path),
        "fonts": font_info,
    }


def run_benchmark(compiled_dir: str) -> Dict[str, Any]:
    variants = {
        "01_naive": os.path.join(compiled_dir, "01_naive.pdf"),
        "02_reordered_tagged": os.path.join(compiled_dir, "02_reordered_tagged.pdf"),
        "03_dual_layer_vector_3tr": os.path.join(compiled_dir, "03_dual_layer_vector_3tr.pdf"),
    }

    report: Dict[str, Any] = {"variants": {}, "pixel_diff": {}}
    ref_pdf = variants["01_naive"]
    ref_size = os.path.getsize(ref_pdf)
    ref_arr = render_rgb_array(ref_pdf, dpi=150)

    for name, path in variants.items():
        extractions = extract_all_parsers(path)
        scores = {p: evaluate_extraction(txt) for p, txt in extractions.items()}
        finfo = inspect_font_streams(path)
        report["variants"][name] = {
            "path": path,
            "size_bytes": finfo["file_bytes"],
            "delta_bytes": finfo["file_bytes"] - ref_size,
            "fonts": finfo["fonts"],
            "scores": scores,
            "extractions": extractions,
        }
        if name != "01_naive":
            report["pixel_diff"][name] = pixel_diff_stats(ref_arr, path, dpi=150)

    # Print clean summary table
    print("\n=== 1. FILE SIZE & KOREAN CID SUBSET OVERHEAD ===")
    for name, data in report["variants"].items():
        delta = data["delta_bytes"]
        sign = "+" if delta >= 0 else ""
        print(f"  {name:28s}: {data['size_bytes']:>8,} B ({sign}{delta:,} B) | fonts={len(data['fonts'])}")

    print("\n=== 2. VISUAL RENDERING PIXEL DIFF (150 DPI vs 01_naive) ===")
    for name, pstat in report["pixel_diff"].items():
        print(
            f"  {name:28s}: total={pstat['diff_pixels_total']}px "
            f"(body={pstat['diff_pixels_body']}px, footer={pstat['diff_pixels_footer']}px, "
            f"max_delta={pstat['max_channel_delta']}) -> exact_0px={pstat['exact_0px']}"
        )

    print("\n=== 3. MULTI-PARSER EXTRACTION MATRIX ===")
    header = f"  {'Variant':26s} | {'Parser':13s} | {'1-Col Clean':11s} | {'Skill Alt':9s} | {'Footer 0':8s}"
    print(header)
    print("  " + "-" * (len(header) - 2))
    for name, data in report["variants"].items():
        for parser, sc in data["scores"].items():
            print(
                f"  {name:26s} | {parser:13s} | "
                f"{'PASS' if sc['no_interleave'] else 'FAIL':11s} | "
                f"{'PASS' if sc['has_skill_alt'] else 'FAIL':9s} | "
                f"{'PASS' if sc['footer_clean'] else 'FAIL':8s}"
            )

    out_json = os.path.join(compiled_dir, "benchmark_report.json")
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(f"\nSaved full report to {out_json}")
    return report


if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    run_benchmark(os.path.join(root, "samples", "compiled"))
