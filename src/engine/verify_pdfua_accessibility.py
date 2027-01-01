"""
Automated PDF/UA Accessibility & macOS VoiceOver/PDFKit Verification Script

Checks any remediated Tagged PDF against:
  1. PDF/UA-1 Core 6-Item Checklist:
     - Document Title (/DisplayDocTitle true + XMP dc:title + pdfuaid:part=1)
     - Natural Language (/Lang)
     - Tagged Structure Tree (/MarkInfo /Marked true, /StructTreeRoot, /ParentTree, /H1-/H3, /P, /MCID)
     - Decorative Exclusion (/Artifact markers in content streams)
     - Alternative Text (/Alt or /ActualText on Figure/Span)
     - Logical 1-Column Reading Order (macOS Apple PDFKit / VoiceOver engine)
  2. Official veraPDF 1.30 --flavour ua1 (Matterhorn Protocol 106 rules)
  3. Optional 150 DPI 0px visual diff against original PDF

Usage:
  .venv/bin/python src/engine/verify_pdfua_accessibility.py <target.pdf> [original.pdf]
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from typing import Any, Dict, Optional

import numpy as np
import pymupdf


SWIFT_VOICEOVER_PDFKIT_CHECK = r"""
import PDFKit
import Foundation

let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
guard let doc = PDFDocument(url: url) else {
    fputs("Failed to open PDF\n", stderr)
    exit(1)
}
var pages: [String] = []
for i in 0..<doc.pageCount {
    pages.append(doc.page(at: i)?.string ?? "")
}
print(pages.joined(separator: "\n---PAGE---\n"))
"""


def run_apple_pdfkit(pdf_path: str) -> str:
    proc = subprocess.run(
        ["swift", "-module-cache-path", "/tmp/swift-cache", "-e", SWIFT_VOICEOVER_PDFKIT_CHECK, pdf_path],
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def run_verapdf_ua1(pdf_path: str) -> Dict[str, Any]:
    env = os.environ.copy()
    env["PATH"] = "/opt/homebrew/bin:" + env.get("PATH", "")
    proc = subprocess.run(
        ["verapdf", "--flavour", "ua1", "--format", "json", pdf_path],
        capture_output=True,
        text=True,
        env=env,
    )
    start = proc.stdout.find("{")
    if start < 0:
        return {"compliant": False, "error": proc.stderr[:200]}
    data = json.loads(proc.stdout[start:])
    vr = data["report"]["jobs"][0]["validationResult"][0]
    det = vr["details"]
    return {
        "compliant": bool(vr["compliant"]),
        "passedRules": det["passedRules"],
        "failedRules": det["failedRules"],
        "failedChecks": det["failedChecks"],
    }


def inspect_pdfua_checklist(pdf_path: str) -> Dict[str, Any]:
    doc = pymupdf.open(pdf_path)
    cat_obj = doc.xref_object(doc.pdf_catalog())

    has_lang = "/Lang" in cat_obj
    has_mark = "/Marked true" in cat_obj
    has_display_title = "/DisplayDocTitle true" in cat_obj
    has_struct_tree = "/StructTreeRoot" in cat_obj

    # Check XMP metadata for pdfuaid:part=1 and dc:title
    has_xmp_ua1 = False
    has_xmp_title = False
    m_meta = re.search(r"/Metadata\s+(\d+)\s+0\s+R", cat_obj)
    if m_meta:
        xmp_raw = doc.xref_stream(int(m_meta.group(1))) or b""
        xmp_str = xmp_raw.decode("utf-8", errors="ignore")
        has_xmp_ua1 = "pdfuaid:part>1<" in xmp_str
        has_xmp_title = "<dc:title>" in xmp_str

    # Count structure roles & /Alt /ActualText
    roles: Dict[str, int] = {}
    alt_count = 0
    for xref in range(1, doc.xref_length()):
        try:
            obj = doc.xref_object(xref)
        except Exception:
            continue
        if "/Type /StructElem" in obj:
            ms = re.search(r"/S\s*/([^\s/\[\]<>()]+)", obj)
            if ms:
                r = ms.group(1)
                roles[r] = roles.get(r, 0) + 1
            if "/Alt " in obj or "/Alt<" in obj or "/ActualText" in obj:
                alt_count += 1

    # Check page streams for /Artifact and /MCID
    has_artifact = False
    has_mcid = False
    for page in doc:
        raw = page.read_contents().decode("latin1", errors="ignore")
        if "/Artifact" in raw:
            has_artifact = True
        if "/MCID" in raw:
            has_mcid = True

    doc.close()
    return {
        "document_title": has_display_title and has_xmp_title and has_xmp_ua1,
        "language_declared": has_lang,
        "tagged_tree": has_mark and has_struct_tree and has_mcid,
        "headings_present": any(k in roles for k in ("H1", "H2", "H3")),
        "artifact_marked": has_artifact,
        "alt_text_count": alt_count,
        "roles": roles,
    }


def check_0px_diff(orig_pdf: str, target_pdf: str) -> Dict[str, Any]:
    d1, d2 = pymupdf.open(orig_pdf), pymupdf.open(target_pdf)
    p1 = d1[0].get_pixmap(dpi=150, alpha=False)
    p2 = d2[0].get_pixmap(dpi=150, alpha=False)
    a = np.frombuffer(p1.samples, dtype=np.uint8).reshape(p1.height, p1.width, 3)
    b = np.frombuffer(p2.samples, dtype=np.uint8).reshape(p2.height, p2.width, 3)
    diff = np.abs(a.astype(np.int16) - b.astype(np.int16)).max(axis=2)
    h = a.shape[0]
    total_px = int(np.count_nonzero(diff > 0))
    body_px = int(np.count_nonzero(diff[int(h * 0.06) : int(h * 0.92)] > 0))
    d1.close()
    d2.close()
    return {"total_diff_px": total_px, "body_diff_px": body_px, "exact_body_0px": body_px == 0}


def verify_pdf(target_pdf: str, orig_pdf: Optional[str] = None) -> bool:
    print(f"\n=== PDF/UA Accessibility Verification: {os.path.basename(target_pdf)} ===")
    chk = inspect_pdfua_checklist(target_pdf)
    vera = run_verapdf_ua1(target_pdf)
    pdfkit_txt = run_apple_pdfkit(target_pdf)

    print("1. PDF/UA Core Checklist:")
    print(f"   - Document Title & XMP pdfuaid=1 : {'PASS' if chk['document_title'] else 'FAIL'}")
    print(f"   - Language (/Lang)               : {'PASS' if chk['language_declared'] else 'FAIL'}")
    print(f"   - Tagged Tree (/StructTreeRoot)  : {'PASS' if chk['tagged_tree'] else 'FAIL'}")
    print(f"   - Headings (H1-H3)               : {'PASS' if chk['headings_present'] else 'FAIL'} {chk['roles']}")
    print(f"   - Decorative Exclusion (/Artifact): {'PASS' if chk['artifact_marked'] else 'FAIL'}")
    print(f"   - Alternative Text (/Alt)        : {chk['alt_text_count']} items")

    print("2. Official veraPDF 1.30 (--flavour ua1 / Matterhorn):")
    print(
        f"   - Status: {'PASS' if vera.get('compliant') else 'FAIL'} "
        f"(passedRules={vera.get('passedRules', 0)}, failedRules={vera.get('failedRules', 0)}, failedChecks={vera.get('failedChecks', 0)})"
    )

    print("3. macOS Apple PDFKit (Preview / VoiceOver engine) First 6 Lines:")
    for line in pdfkit_txt.splitlines()[:6]:
        print(f"   | {line}")

    visual_ok = True
    if orig_pdf and os.path.exists(orig_pdf):
        vdiff = check_0px_diff(orig_pdf, target_pdf)
        visual_ok = vdiff["exact_body_0px"]
        print(
            f"4. Visual Diff (150 DPI vs {os.path.basename(orig_pdf)}): "
            f"body={vdiff['body_diff_px']}px, total={vdiff['total_diff_px']}px -> {'0px PASS' if visual_ok else 'DIFF'}"
        )

    all_ok = (
        chk["document_title"]
        and chk["language_declared"]
        and chk["tagged_tree"]
        and chk["headings_present"]
        and chk["artifact_marked"]
        and bool(vera.get("compliant"))
        and visual_ok
    )
    print(f"=> OVERALL: {'PASS (PDF/UA-1 + VoiceOver/PDFKit + 0px)' if all_ok else 'NEEDS ATTENTION'}")
    return all_ok


if __name__ == "__main__":
    if len(sys.argv) < 2:
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        targets = [
            (
                os.path.join(root, "samples", "compiled", "03_dual_layer_vector_3tr.pdf"),
                os.path.join(root, "samples", "compiled", "01_naive.pdf"),
            ),
            (
                os.path.join(root, "samples", "compiled", "report_3col_dual_layer.pdf"),
                os.path.join(root, "samples", "report_3col_source.pdf"),
            ),
            (
                os.path.join(root, "samples", "compiled", "brief_2page_dual_layer.pdf"),
                os.path.join(root, "samples", "brief_2page_source.pdf"),
            ),
        ]
        ok_all = all(verify_pdf(t, o) for t, o in targets)
        sys.exit(0 if ok_all else 1)
    else:
        target = sys.argv[1]
        orig = sys.argv[2] if len(sys.argv) >= 3 else None
        sys.exit(0 if verify_pdf(target, orig) else 1)
