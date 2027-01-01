"""
Dual-Layer PDF Compiler Engine (ISO 32000-1)

Takes a 2-column Korean+English PDF and compiles 3 variants:
  1. 01_naive.pdf               - Original export (interleaved stream, raw footer, silent skill bars)
  2. 02_reordered_tagged.pdf    - Reordered 1-column content stream + ISO 32000-1 StructTreeRoot
                                  (/H1, /H2, /P, /Artifact for footer, /ActualText for skill bars)
  3. 03_dual_layer_vector_3tr.pdf - Vectorized footer (0B text stream) + 1-column logical stream
                                  + 3 Tr invisible Korean/English text layer with CIDFontType2
                                  + /ToUnicode CMap subset + StructTreeRoot.
"""
from __future__ import annotations

import functools
import os
import re
import shutil
from dataclasses import dataclass, field
from typing import List, Tuple, Optional, Dict

import pymupdf
from fontTools.ttLib import TTFont
from fontTools.pens.basePen import BasePen

FONT_PATH = "/System/Library/Fonts/Supplemental/AppleGothic.ttf"

_RE_TM = re.compile(
    r"([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+Tm"
)
_RE_TF = re.compile(r"/\S+\s+([-0-9.]+)\s+Tf")
_RE_RG = re.compile(r"([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+rg")
_RE_BFRANGE = re.compile(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>")
_RE_F1_PREFIX = re.compile(r"BT\s+/F1\s+[\d.]+\s+Tf\s+[\d.]+\s+TL\s+ET")
_RE_TOUNICODE = re.compile(r"/ToUnicode\s+(\d+)\s+0\s+R")


@functools.lru_cache(maxsize=4)
def _load_ttfont_metrics(font_path: str):
    """Parse TrueType font tables once per process instead of re-reading 15MB per call."""
    tt = TTFont(font_path)
    return (
        tt.getBestCmap(),
        tt.getGlyphSet(),
        tt["hmtx"].metrics,
        float(tt["head"].unitsPerEm),
    )


@dataclass
class TextBlockInfo:
    index: int
    raw_bytes: bytes
    x0: float
    y_pdf: float  # PDF coordinate (origin bottom-left)
    y_top: float  # Top-down coordinate (origin top-left)
    text: str
    font_size: float
    color_rgb: Tuple[float, float, float]
    is_footer: bool = False
    column: str = "main"  # "main" | "sidebar" | "footer"


@dataclass
class SkillBarInfo:
    x0: float
    y_pdf: float
    y_top: float
    width: float
    height: float
    filled: int
    total: int
    label: str
    alt_text: str


@dataclass
class PageAnalysis:
    width: float
    height: float
    gutter_x: float
    blocks: List[TextBlockInfo] = field(default_factory=list)
    skill_bars: List[SkillBarInfo] = field(default_factory=list)
    footer_blocks: List[TextBlockInfo] = field(default_factory=list)


class PdfPathPen(BasePen):
    """Converts TrueType quadratic glyph outlines into exact PDF cubic path operators."""

    def __init__(self, glyphSet, scale: float, tx: float, ty: float):
        super().__init__(glyphSet)
        self.scale = scale
        self.tx = tx
        self.ty = ty
        self.ops: List[str] = []
        self._cur = (0.0, 0.0)

    def _pt(self, pt: Tuple[float, float]) -> Tuple[float, float]:
        return (self.tx + pt[0] * self.scale, self.ty + pt[1] * self.scale)

    def _moveTo(self, p0):
        x, y = self._pt(p0)
        self._cur = (x, y)
        self.ops.append(f"{x:.3f} {y:.3f} m")

    def _lineTo(self, p1):
        x, y = self._pt(p1)
        self._cur = (x, y)
        self.ops.append(f"{x:.3f} {y:.3f} l")

    def _curveToOne(self, p1, p2, p3):
        x1, y1 = self._pt(p1)
        x2, y2 = self._pt(p2)
        x3, y3 = self._pt(p3)
        self._cur = (x3, y3)
        self.ops.append(f"{x1:.3f} {y1:.3f} {x2:.3f} {y2:.3f} {x3:.3f} {y3:.3f} c")

    def _qCurveToOne(self, p1, p2):
        # Exact degree elevation from quadratic (cur, q, end) to cubic (c1, c2, end)
        x0, y0 = self._cur
        qx, qy = self._pt(p1)
        x2, y2 = self._pt(p2)
        c1x = x0 + (2.0 / 3.0) * (qx - x0)
        c1y = y0 + (2.0 / 3.0) * (qy - y0)
        c2x = x2 + (2.0 / 3.0) * (qx - x2)
        c2y = y2 + (2.0 / 3.0) * (qy - y2)
        self._cur = (x2, y2)
        self.ops.append(f"{c1x:.3f} {c1y:.3f} {c2x:.3f} {c2y:.3f} {x2:.3f} {y2:.3f} c")

    def _closePath(self):
        self.ops.append("h")


def text_to_vector_pdf_stream(
    text: str,
    x: float,
    y_pdf: float,
    font_size: float,
    color_rgb: Tuple[float, float, float],
    font_path: str = FONT_PATH,
) -> bytes:
    """
    Render a line of Korean/English text into 100% pure PDF vector paths (m/l/c/h/f*)
    with ZERO text operators (0 bytes of extractable text in any parser).
    """
    cmap, glyph_set, hmtx, upem = _load_ttfont_metrics(font_path)
    scale = font_size / upem

    r, g, b = color_rgb
    lines = ["q", f"{r:.6f} {g:.6f} {b:.6f} rg"]
    cur_x = x
    for ch in text:
        gname = cmap.get(ord(ch))
        if not gname:
            cur_x += font_size * 0.5
            continue
        pen = PdfPathPen(glyph_set, scale, cur_x, y_pdf)
        glyph_set[gname].draw(pen)
        if pen.ops:
            lines.append("n " + " ".join(pen.ops) + " f*")
        adv, _lsb = hmtx[gname]
        cur_x += adv * scale
    lines.append("Q")
    return ("\n".join(lines) + "\n").encode("ascii")


def _split_top_level_q_blocks(stream_text: str) -> Tuple[str, List[str]]:
    """
    Split a PDF content stream into (prefix, list of top-level q...Q blocks).
    Works cleanly on ReportLab / Figma / standard PDF streams where graphics/text
    operations are encapsulated in q...Q pairs.
    """
    lines = stream_text.splitlines()
    prefix_lines: List[str] = []
    blocks: List[str] = []
    cur: List[str] = []
    depth = 0
    started = False

    for line in lines:
        stripped = line.strip()
        if not started and stripped != "q":
            prefix_lines.append(line)
            continue
        if stripped == "q":
            if depth == 0:
                started = True
                cur = [line]
            else:
                cur.append(line)
            depth += 1
        elif stripped == "Q":
            depth = max(0, depth - 1)
            cur.append(line)
            if depth == 0 and cur:
                blocks.append("\n".join(cur))
                cur = []
        else:
            if depth > 0:
                cur.append(line)
            else:
                # Standalone line outside q...Q
                if stripped:
                    blocks.append(line)
    if cur:
        blocks.append("\n".join(cur))
    return "\n".join(prefix_lines), blocks


def _extract_tm_and_size(block_str: str) -> Tuple[Optional[float], Optional[float], float, Tuple[float, float, float]]:
    """Extract (x, y_pdf, font_size, rgb) from a q...Q text block."""
    m_tm = _RE_TM.search(block_str)
    x = float(m_tm.group(5)) if m_tm else None
    y = float(m_tm.group(6)) if m_tm else None

    m_tf = _RE_TF.search(block_str)
    size = float(m_tf.group(1)) if m_tf else 10.0

    m_rg = _RE_RG.search(block_str)
    if m_rg:
        rgb = (float(m_rg.group(1)), float(m_rg.group(2)), float(m_rg.group(3)))
    else:
        rgb = (0.055, 0.102, 0.122)
    return x, y, size, rgb


def _detect_gutter(xs: List[float], page_w: float) -> float:
    """Detect the 2-column gutter X coordinate from text start X coordinates."""
    if not xs:
        return page_w * 0.36
    # Exclude footer-like full-width left edge if sparse; cluster X values in [0.15W, 0.6W]
    sorted_x = sorted(set(round(x, 1) for x in xs))
    best_gap = 0.0
    gutter = page_w * 0.36
    for a, b in zip(sorted_x, sorted_x[1:]):
        mid = (a + b) / 2.0
        if 0.18 * page_w <= mid <= 0.58 * page_w and (b - a) > best_gap:
            best_gap = b - a
            gutter = mid
    return gutter


def _detect_skill_bars(page: pymupdf.Page, text_lines: List[dict]) -> List[SkillBarInfo]:
    """
    Detect rows of 3..6 small aligned vector shapes (circles/rects) representing
    visual proficiency bars, and compute filled/total count + nearest preceding label.
    """
    drawings = page.get_drawings()
    small_shapes = []
    for d in drawings:
        r = d["rect"]
        w, h = r.width, r.height
        if 3.0 <= w <= 16.0 and 3.0 <= h <= 16.0 and abs(w - h) <= 4.0:
            is_filled = d.get("fill") is not None
            small_shapes.append((r, is_filled))

    # Group shapes by similar Y center (within 4pt)
    rows: List[List[Tuple[pymupdf.Rect, bool]]] = []
    for rect, filled in sorted(small_shapes, key=lambda item: (round(item[0].y0, 1), item[0].x0)):
        cy = (rect.y0 + rect.y1) / 2.0
        placed = False
        for row in rows:
            rcy = (row[0][0].y0 + row[0][0].y1) / 2.0
            if abs(cy - rcy) <= 4.0:
                row.append((rect, filled))
                placed = True
                break
        if not placed:
            rows.append([(rect, filled)])

    skill_bars: List[SkillBarInfo] = []
    page_h = page.rect.height
    for row in rows:
        if not (3 <= len(row) <= 6):
            continue
        row.sort(key=lambda item: item[0].x0)
        x0 = row[0][0].x0
        x1 = row[-1][0].x1
        y0 = min(item[0].y0 for item in row)
        y1 = max(item[0].y1 for item in row)
        filled_cnt = sum(1 for _, f in row if f)
        total_cnt = len(row)

        # Find closest text line directly above this bar in the same X range
        label = "Skill"
        best_dy = 999.0
        for tl in text_lines:
            lx0, _, _, ly1 = tl["bbox"]
            dy = y0 - ly1
            if -4.0 <= dy <= 24.0 and abs(lx0 - x0) <= 35.0 and dy < best_dy:
                best_dy = dy
                label = tl["text"].strip()

        alt_text = f"숙련도: {filled_cnt}/{total_cnt} (Proficiency: {filled_cnt}/{total_cnt})"
        skill_bars.append(
            SkillBarInfo(
                x0=x0,
                y_pdf=page_h - y1,
                y_top=y0,
                width=x1 - x0,
                height=y1 - y0,
                filled=filled_cnt,
                total=total_cnt,
                label=label,
                alt_text=alt_text,
            )
        )
    return skill_bars


def _extract_page_text_lines(page: pymupdf.Page) -> List[dict]:
    """Extract Unicode text lines with bounding boxes via PyMuPDF."""
    lines: List[dict] = []
    for blk in page.get_text("dict")["blocks"]:
        if blk["type"] != 0:
            continue
        for line in blk["lines"]:
            txt = "".join(span["text"] for span in line["spans"]).strip()
            if txt:
                lines.append({"bbox": line["bbox"], "text": txt, "size": line["spans"][0]["size"]})
    return lines


def _match_nearest_line(x: float, y_top: float, lines: List[dict]) -> str:
    """Find the PyMuPDF text line closest to (x, y_top)."""
    matched_text = ""
    best_dist = 999.0
    for tl in lines:
        lx0, _, _, ly1 = tl["bbox"]
        dist = abs(lx0 - x) + abs(ly1 - y_top)
        if dist < best_dist:
            best_dist = dist
            matched_text = tl["text"]
    return matched_text


def analyze_page(pdf_path: str) -> Tuple[PageAnalysis, str, List[str]]:
    """Analyze page 0 of a PDF and return structured analysis + parsed content blocks."""
    doc = pymupdf.open(pdf_path)
    page = doc[0]
    w, h = page.rect.width, page.rect.height
    pymupdf_lines = _extract_page_text_lines(page)

    stream_str = page.read_contents().decode("latin1")
    prefix, raw_blocks = _split_top_level_q_blocks(stream_str)

    text_blocks: List[TextBlockInfo] = []
    non_footer_xs: List[float] = []

    for idx, blk_str in enumerate(raw_blocks):
        if "BT" not in blk_str or ("Tj" not in blk_str and "TJ" not in blk_str):
            continue
        x, y_pdf, size, rgb = _extract_tm_and_size(blk_str)
        if x is None or y_pdf is None:
            continue
        y_top = h - y_pdf
        matched_text = _match_nearest_line(x, y_top, pymupdf_lines)

        is_footer = y_pdf < h * 0.08 or bool(
            re.search(r"Page\s+\d+\s+of\s+\d+|Confidential|포트폴리오\s+\d{4}", matched_text, re.I)
        )
        if not is_footer:
            non_footer_xs.append(x)

        text_blocks.append(
            TextBlockInfo(
                index=idx,
                raw_bytes=blk_str.encode("latin1"),
                x0=x,
                y_pdf=y_pdf,
                y_top=y_top,
                text=matched_text,
                font_size=size,
                color_rgb=rgb,
                is_footer=is_footer,
            )
        )

    gutter_x = _detect_gutter(non_footer_xs, w)
    footer_blocks = []
    for tb in text_blocks:
        if tb.is_footer:
            tb.column = "footer"
            footer_blocks.append(tb)
        elif tb.x0 >= gutter_x:
            tb.column = "main"
        else:
            tb.column = "sidebar"

    skill_bars = _detect_skill_bars(page, pymupdf_lines)
    doc.close()

    return (
        PageAnalysis(
            width=w,
            height=h,
            gutter_x=gutter_x,
            blocks=text_blocks,
            skill_bars=skill_bars,
            footer_blocks=footer_blocks,
        ),
        prefix,
        raw_blocks,
    )


def _pdf_utf16be_hex(s: str) -> str:
    """Encode a Unicode string as a PDF UTF-16BE hex string with BOM."""
    return "<FEFF" + s.encode("utf-16-be").hex().upper() + ">"


def _build_logical_order(analysis: PageAnalysis) -> List[TextBlockInfo]:
    """Return non-footer text blocks in clean 1-column logical reading order:
    Main column (top-to-bottom), then Sidebar column (top-to-bottom).
    """
    main = sorted([b for b in analysis.blocks if b.column == "main"], key=lambda b: -b.y_pdf)
    sidebar = sorted([b for b in analysis.blocks if b.column == "sidebar"], key=lambda b: -b.y_pdf)
    return main + sidebar


def _build_pdfua1_xmp(title: str) -> bytes:
    """Build a valid ISO 14289-1 (PDF/UA-1) XMP Metadata packet."""
    safe_title = (
        title.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    )
    xmp = f'''<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:dc="http://purl.org/dc/elements/1.1/"
      xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/"
      xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <pdfuaid:part>1</pdfuaid:part>
      <dc:title>
        <rdf:Alt>
          <rdf:li xml:lang="x-default">{safe_title}</rdf:li>
        </rdf:Alt>
      </dc:title>
      <xmp:CreatorTool>Dual-Layer PDF Compiler (ISO 32000-1 / PDF/UA-1)</xmp:CreatorTool>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>'''
    return xmp.encode("utf-8")


def _normalize_tounicode_cmaps(doc: pymupdf.Document) -> None:
    """
    Ensure every /CIDFontType2 dictionary has /CIDToGIDMap /Identity (PDF/UA-1 7.21.3.2-1),
    and expand /ToUnicode CMap bfrange entries into exact bfchar entries (only reading actual
    /ToUnicode CMap streams instead of decompressing every image/font stream in the PDF).
    """
    tounicode_xrefs = set()
    for xref in range(1, doc.xref_length()):
        try:
            obj = doc.xref_object(xref)
        except Exception:
            continue
        if "/Subtype /CIDFontType2" in obj and "/CIDToGIDMap" not in obj:
            doc.xref_set_key(xref, "CIDToGIDMap", "/Identity")
        for m in _RE_TOUNICODE.finditer(obj):
            tounicode_xrefs.add(int(m.group(1)))

    for xref in tounicode_xrefs:
        if not doc.xref_is_stream(xref):
            continue
        try:
            raw = doc.xref_stream(xref)
        except Exception:
            continue
        if not (raw and b"beginbfrange" in raw and b"begincmap" in raw):
            continue

        lines = raw.decode("latin1", errors="ignore").splitlines()
        out_lines: List[str] = []
        i = 0
        changed = False
        while i < len(lines):
            if not lines[i].strip().endswith("beginbfrange"):
                out_lines.append(lines[i])
                i += 1
                continue
            changed = True
            i += 1
            entries: List[str] = []
            while i < len(lines) and lines[i].strip() != "endbfrange":
                m = _RE_BFRANGE.match(lines[i].strip())
                if m:
                    s_hex, e_hex, u_hex = m.groups()
                    s_val, e_val, u_val = int(s_hex, 16), int(e_hex, 16), int(u_hex, 16)
                    w_s, w_u = len(s_hex), len(u_hex)
                    for offset in range(e_val - s_val + 1):
                        entries.append(f"<{s_val + offset:0{w_s}X}> <{u_val + offset:0{w_u}X}>")
                i += 1
            for k in range(0, len(entries), 100):
                chunk = entries[k : k + 100]
                out_lines.append(f"{len(chunk)} beginbfchar")
                out_lines.extend(chunk)
                out_lines.append("endbfchar")
            i += 1
        if changed:
            doc.update_stream(xref, ("\n".join(out_lines) + "\n").encode("ascii"))


def _attach_struct_tree(
    doc: pymupdf.Document,
    page: pymupdf.Page,
    struct_items: List[Tuple[str, int, Optional[str]]],
    pdfua1_metadata: bool = False,
    title: str = "Dual-Layer Resume PDF",
    lang: str = "ko-KR",
) -> None:
    """
    Attach a valid ISO 32000-1 /StructTreeRoot to the PDF document.
    When pdfua1_metadata=True, also attaches ISO 14289-1 (PDF/UA-1) XMP Metadata,
    /Lang, and /ViewerPreferences /DisplayDocTitle.
    """
    catalog_xref = doc.pdf_catalog()
    page_xref = page.xref

    struct_root_xref = doc.get_new_xref()
    doc_elem_xref = doc.get_new_xref()
    parent_tree_xref = doc.get_new_xref()

    kid_xrefs: List[int] = []
    mcid_to_xref: Dict[int, int] = {}

    for role, mcid, actual_text in struct_items:
        elem_xref = doc.get_new_xref()
        actual_str = f" /ActualText {_pdf_utf16be_hex(actual_text)}" if actual_text else ""
        doc.update_object(
            elem_xref,
            f"<< /Type /StructElem /S /{role} /P {doc_elem_xref} 0 R /Pg {page_xref} 0 R /K {mcid}{actual_str} >>",
        )
        kid_xrefs.append(elem_xref)
        mcid_to_xref[mcid] = elem_xref

    kids_arr = " ".join(f"{x} 0 R" for x in kid_xrefs)
    doc.update_object(
        doc_elem_xref,
        f"<< /Type /StructElem /S /Document /P {struct_root_xref} 0 R /K [ {kids_arr} ] >>",
    )

    max_mcid = max(mcid_to_xref.keys(), default=-1)
    pt_refs = " ".join(f"{mcid_to_xref[i]} 0 R" if i in mcid_to_xref else "null" for i in range(max_mcid + 1))
    doc.update_object(
        parent_tree_xref,
        f"<< /Nums [ 0 [ {pt_refs} ] ] >>",
    )

    doc.update_object(
        struct_root_xref,
        f"<< /Type /StructTreeRoot /K {doc_elem_xref} 0 R /ParentTree {parent_tree_xref} 0 R /ParentTreeNextKey 1 >>",
    )

    doc.xref_set_key(catalog_xref, "MarkInfo", "<< /Marked true >>")
    doc.xref_set_key(catalog_xref, "StructTreeRoot", f"{struct_root_xref} 0 R")
    doc.xref_set_key(page_xref, "StructParents", "0")
    doc.xref_set_key(page_xref, "Tabs", "/S")

    if pdfua1_metadata:
        doc.xref_set_key(catalog_xref, "Lang", f"({lang})")
        doc.xref_set_key(catalog_xref, "ViewerPreferences", "<< /DisplayDocTitle true >>")
        xmp_xref = doc.get_new_xref()
        doc.update_object(xmp_xref, "<< /Type /Metadata /Subtype /XML >>")
        doc.update_stream(xmp_xref, _build_pdfua1_xmp(title), compress=False)
        doc.xref_set_key(catalog_xref, "Metadata", f"{xmp_xref} 0 R")


def compile_three_variants(input_pdf: str, out_dir: str) -> Dict[str, str]:
    """
    Compile 3 PDF variants from `input_pdf` into `out_dir`:
      - naive: 01_naive.pdf
      - tagged: 02_reordered_tagged.pdf
      - dual: 03_dual_layer_vector_3tr.pdf
    """
    os.makedirs(out_dir, exist_ok=True)
    analysis, prefix, raw_blocks = analyze_page(input_pdf)
    text_indices = {b.index for b in analysis.blocks}
    logical_blocks = _build_logical_order(analysis)

    # Map skill bars to the logical text block immediately above them
    skill_bar_by_block: Dict[int, SkillBarInfo] = {}
    for sb in analysis.skill_bars:
        best_b = None
        best_dy = 999.0
        for b in logical_blocks:
            dy = b.y_pdf - sb.y_pdf
            if 0.0 <= dy <= 32.0 and abs(b.x0 - sb.x0) <= 35.0:
                if dy < best_dy:
                    best_dy = dy
                    best_b = b
        if best_b is not None:
            skill_bar_by_block[best_b.index] = sb

    # ------------------------------------------------------------------
    # Variant 1: 01_naive.pdf (original untouched)
    # ------------------------------------------------------------------
    p_naive = os.path.join(out_dir, "01_naive.pdf")
    shutil.copyfile(input_pdf, p_naive)

    # ------------------------------------------------------------------
    # Variant 2: 02_reordered_tagged.pdf (Reordered stream + StructTreeRoot)
    # ------------------------------------------------------------------
    p_tagged = os.path.join(out_dir, "02_reordered_tagged.pdf")
    doc2 = pymupdf.open(input_pdf)
    page2 = doc2[0]

    stream_parts_2: List[bytes] = [prefix.encode("latin1")]
    # Non-text vector graphics first (exact same visual paint order)
    for idx, blk_str in enumerate(raw_blocks):
        if idx not in text_indices:
            stream_parts_2.append(blk_str.encode("latin1"))

    struct_items_2: List[Tuple[str, int, Optional[str]]] = []
    mcid = 0
    for b in logical_blocks:
        role = "H1" if b.font_size >= 18 else ("H2" if b.text.isupper() and len(b.text) <= 20 else "P")
        stream_parts_2.append(f"/{role} << /MCID {mcid} >> BDC".encode("ascii"))
        stream_parts_2.append(b.raw_bytes)
        stream_parts_2.append(b"EMC")
        struct_items_2.append((role, mcid, None))
        mcid += 1

        if b.index in skill_bar_by_block:
            sb = skill_bar_by_block[b.index]
            # Standard /ActualText tag (no 3 Tr) — tests whether parsers respect /ActualText!
            alt_hex = _pdf_utf16be_hex(sb.alt_text)
            stream_parts_2.append(f"/Span << /MCID {mcid} /ActualText {alt_hex} >> BDC".encode("ascii"))
            stream_parts_2.append(b"EMC")
            struct_items_2.append(("Span", mcid, sb.alt_text))
            mcid += 1

    # Footer wrapped in /Artifact (still text in stream — tests whether parsers ignore /Artifact!)
    for fb in analysis.footer_blocks:
        stream_parts_2.append(b"/Artifact << /Type /Pagination /Subtype /Footer >> BDC")
        stream_parts_2.append(fb.raw_bytes)
        stream_parts_2.append(b"EMC")

    new_stream_2 = b"\n".join(stream_parts_2) + b"\n"
    contents_xref_2 = page2.get_contents()[0]
    doc2.update_stream(contents_xref_2, new_stream_2)
    _attach_struct_tree(doc2, page2, struct_items_2)
    doc2.save(p_tagged, garbage=3, deflate=True)
    doc2.close()

    # ------------------------------------------------------------------
    # Variant 3: 03_dual_layer_vector_3tr.pdf (Vector Footer + 1-col Stream + 3 Tr CID Subset)
    # ------------------------------------------------------------------
    p_dual = os.path.join(out_dir, "03_dual_layer_vector_3tr.pdf")
    doc3 = pymupdf.open(input_pdf)
    page3 = doc3[0]

    # Insert Korean TrueType font for 3 Tr invisible layer, then subset!
    # Strip ReportLab's unused default `BT /F1 12 Tf 14.4 TL ET` from prefix so no unembedded Helvetica is referenced.
    clean_prefix = _RE_F1_PREFIX.sub("", prefix).strip()
    stream_parts_3: List[bytes] = [clean_prefix.encode("latin1")] if clean_prefix else []
    # Wrap ALL decorative / non-text vector graphics in /Artifact (PDF/UA-1 Matterhorn 01-005!)
    stream_parts_3.append(b"/Artifact BMC")
    for idx, blk_str in enumerate(raw_blocks):
        if idx not in text_indices:
            stream_parts_3.append(blk_str.encode("latin1"))
    stream_parts_3.append(b"EMC")

    # Replace footer text with 100% pure vector outlines (0 bytes of text stream!)
    for fb in analysis.footer_blocks:
        stream_parts_3.append(b"/Artifact << /Type /Pagination /Subtype /Footer >> BDC")
        vec_footer = text_to_vector_pdf_stream(
            text=fb.text,
            x=fb.x0,
            y_pdf=fb.y_pdf,
            font_size=fb.font_size,
            color_rgb=fb.color_rgb,
            font_path=FONT_PATH,
        )
        stream_parts_3.append(vec_footer)
        stream_parts_3.append(b"EMC")

    # First generate exact 3 Tr BT..ET snippets for each skill bar using PyMuPDF's CID font encoder,
    # so we can interleave each 3 Tr block IMMEDIATELY after its matching skill label in the logical stream!
    page3.insert_font(fontname="F3TR", fontfile=FONT_PATH)
    tr3_snippets: Dict[int, bytes] = {}
    for b_idx, sb in skill_bar_by_block.items():
        before_xrefs = list(page3.get_contents())
        page3.insert_text(
            pymupdf.Point(sb.x0, sb.y_top + sb.height - 1.0),
            sb.alt_text,
            fontname="F3TR",
            fontsize=7.5,
            render_mode=3,  # 3 Tr: invisible text -> 0px visual change
        )
        after_xrefs = list(page3.get_contents())
        new_xrefs = [x for x in after_xrefs if x not in before_xrefs]
        if new_xrefs:
            tr3_snippets[b_idx] = doc3.xref_stream(new_xrefs[-1])

    # Emit logical 1-column body text blocks with inline 3 Tr right after each skill label
    struct_items_3: List[Tuple[str, int, Optional[str]]] = []
    mcid3 = 0
    for b in logical_blocks:
        role = "H1" if b.font_size >= 18 else ("H2" if b.text.isupper() and len(b.text) <= 20 else "P")
        stream_parts_3.append(f"/{role} << /MCID {mcid3} >> BDC".encode("ascii"))
        stream_parts_3.append(b.raw_bytes)
        stream_parts_3.append(b"EMC")
        struct_items_3.append((role, mcid3, None))
        mcid3 += 1

        if b.index in tr3_snippets:
            stream_parts_3.append(f"/Span << /MCID {mcid3} >> BDC".encode("ascii"))
            stream_parts_3.append(tr3_snippets[b.index])
            stream_parts_3.append(b"EMC")
            struct_items_3.append(("Span", mcid3, skill_bar_by_block[b.index].alt_text))
            mcid3 += 1

    new_stream_3 = b"\n".join(stream_parts_3) + b"\n"
    # Replace page /Contents with ONLY our unified single logical stream (preserving /Resources with F3TR)
    contents_xref_3 = page3.get_contents()[0]
    doc3.update_stream(contents_xref_3, new_stream_3)
    doc3.xref_set_key(page3.xref, "Contents", f"{contents_xref_3} 0 R")

    # Subset embedded CID fonts so only the glyphs used in 3 Tr are kept!
    doc3.subset_fonts()
    _normalize_tounicode_cmaps(doc3)
    _attach_struct_tree(
        doc3,
        page3,
        struct_items_3,
        pdfua1_metadata=True,
        title=doc3.metadata.get("title") or "김민지 (MINJI KIM) - Senior Product Designer Resume",
        lang="ko-KR",
    )
    doc3.save(p_dual, garbage=4, deflate=True)
    doc3.close()

    return {
        "naive": p_naive,
        "tagged": p_tagged,
        "dual": p_dual,
    }


if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    src = os.path.join(root, "samples", "resume_2col_kr_en_source.pdf")
    out = os.path.join(root, "samples", "compiled")
    res = compile_three_variants(src, out)
    for k, v in res.items():
        print(f"{k:8s} -> {v} ({os.path.getsize(v):,} bytes)")
