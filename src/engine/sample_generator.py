"""
Realistic 2-column Korean + English Resume PDF Generator (Figma/Canva Export Style)

Generates a real A4 2-column resume PDF with:
- Korean + English text using embedded CIDFontType2 + ToUnicode subset (AppleGothic.ttf)
- Interleaved stream order across left sidebar and right main column (mimicking Figma/Canva exports)
- Pure vector icons (mail, pin, link)
- Pure vector visual skill bars (4/5, 5/5, 4/5) with no alt text
- Selectable running footer text that pollutes body extraction
"""
from __future__ import annotations

import os
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor

from compiler import FONT_PATH

FONT_NAME = "AppleGothic"


def _ensure_font() -> str:
    if FONT_NAME not in pdfmetrics.getRegisteredFontNames():
        if not os.path.exists(FONT_PATH):
            raise FileNotFoundError(f"Korean TrueType font not found at {FONT_PATH}")
        pdfmetrics.registerFont(TTFont(FONT_NAME, FONT_PATH))
    return FONT_NAME


def _draw_envelope_icon(c: canvas.Canvas, x: float, y: float, size: float = 9.0) -> None:
    """Draw a minimal 1px hairline envelope vector icon."""
    c.saveState()
    c.setStrokeColor(HexColor("#50616a"))
    c.setLineWidth(0.9)
    c.rect(x, y, size, size * 0.72, stroke=1, fill=0)
    p = c.beginPath()
    p.moveTo(x, y + size * 0.72)
    p.lineTo(x + size / 2.0, y + size * 0.32)
    p.lineTo(x + size, y + size * 0.72)
    c.drawPath(p, stroke=1, fill=0)
    c.restoreState()


def _draw_pin_icon(c: canvas.Canvas, x: float, y: float, size: float = 9.0) -> None:
    """Draw a minimal location pin vector icon."""
    c.saveState()
    c.setStrokeColor(HexColor("#50616a"))
    c.setLineWidth(0.9)
    cx = x + size * 0.5
    cy = y + size * 0.58
    c.circle(cx, cy, size * 0.28, stroke=1, fill=0)
    p = c.beginPath()
    p.moveTo(cx - size * 0.24, cy - size * 0.14)
    p.lineTo(cx, y)
    p.lineTo(cx + size * 0.24, cy - size * 0.14)
    c.drawPath(p, stroke=1, fill=0)
    c.restoreState()


def _draw_link_icon(c: canvas.Canvas, x: float, y: float, size: float = 9.0) -> None:
    """Draw a minimal link vector icon."""
    c.saveState()
    c.setStrokeColor(HexColor("#50616a"))
    c.setLineWidth(0.9)
    c.roundRect(x, y + 1.5, size * 0.58, size * 0.42, 1.8, stroke=1, fill=0)
    c.roundRect(x + size * 0.36, y + 1.5, size * 0.58, size * 0.42, 1.8, stroke=1, fill=0)
    c.restoreState()


def _draw_skill_dots(c: canvas.Canvas, x: float, y: float, filled: int, total: int = 5) -> None:
    """Draw visual proficiency dots (pure vector, 0 text bytes)."""
    c.saveState()
    r = 4.2
    gap = 13.5
    for i in range(total):
        cx = x + r + i * gap
        cy = y + r
        if i < filled:
            c.setFillColor(HexColor("#0e1a1f"))
            c.setStrokeColor(HexColor("#0e1a1f"))
            c.setLineWidth(1.0)
            c.circle(cx, cy, r, stroke=1, fill=1)
        else:
            c.setStrokeColor(HexColor("#50616a"))
            c.setLineWidth(1.1)
            c.circle(cx, cy, r, stroke=1, fill=0)
    c.restoreState()


def generate_source_resume(out_path: str) -> str:
    """
    Generate a realistic 2-column Korean+English resume PDF where the PDF content
    stream is intentionally interleaved by Y-band (as Figma/Canva often emit).
    """
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    font = _ensure_font()
    w, _ = A4  # 595.27 x 841.89 pt

    c = canvas.Canvas(out_path, pagesize=A4)
    c.setTitle("김민지 (MINJI KIM) - Senior Product Designer Resume")
    c.setAuthor("Minji Kim")

    ink = HexColor("#0e1a1f")
    soft = HexColor("#50616a")
    line = HexColor("#c3cccf")
    sidebar_bg = HexColor("#f2f5f6")

    # 1. Background & Structural Hairlines (pure vector)
    c.saveState()
    c.setFillColor(sidebar_bg)
    c.rect(28, 76, 178, 730, stroke=0, fill=1)
    c.setStrokeColor(line)
    c.setLineWidth(0.8)
    c.line(28, 56, w - 28, 56)
    c.restoreState()

    # Helper for text (always use embedded AppleGothic so zero unembedded Standard 14 fonts exist)
    def txt(x: float, y: float, s: str, size: float, color=ink) -> None:
        c.saveState()
        c.setFillColor(color)
        c.setFont(font, size)
        c.drawString(x, y, s)
        c.restoreState()

    # 2. Interleaved Y-band content stream (mimicking Figma / Canva export order!)
    # Band 1: Top header (Left CONTACT + Right Name/Role interleaved)
    txt(44, 774, "CONTACT", 10, soft)
    txt(232, 768, "김민지 · MINJI KIM", 22, ink)

    _draw_envelope_icon(c, 44, 748)
    txt(58, 749, "minji@example.com", 9.5, ink)
    txt(232, 744, "시니어 프로덕트 디자이너 | Senior Product Designer", 11.5, soft)

    _draw_pin_icon(c, 44, 728)
    txt(58, 730, "서울특별시 강남구 · Seoul, KR", 9.5, soft)

    _draw_link_icon(c, 44, 710)
    txt(58, 711, "portfolio.minjikim.kr", 9.5, soft)

    # Divider under right header
    c.saveState()
    c.setStrokeColor(line)
    c.setLineWidth(0.75)
    c.line(232, 724, w - 28, 724)
    c.restoreState()

    # Band 2: Summary (Right) interleaved with SKILLS header (Left)
    txt(232, 702, "SUMMARY", 10, soft)
    txt(44, 672, "SKILLS", 10, soft)
    txt(232, 682, "복잡한 B2B SaaS와 디자인 시스템의 구조를 단순화하는 7년차 디자이너입니다.", 10, ink)
    txt(232, 664, "접근성 표준(WCAG 2.2)과 코드 프로토타이핑으로 팀 실행 속도를 높입니다.", 10, soft)

    # Band 3: Left Skills + Visual Dots interleaved with Right Experience 1
    txt(44, 646, "Figma & Design Tokens", 10.5, ink)
    txt(232, 628, "EXPERIENCE", 10, soft)
    _draw_skill_dots(c, 44, 628, filled=4, total=5)

    txt(232, 606, "Acme Corp (2023–2026) · Staff Product Designer", 11.5, ink)
    txt(44, 604, "Design Systems", 10.5, ink)
    _draw_skill_dots(c, 44, 586, filled=5, total=5)
    txt(232, 586, "• 12개 제품군의 통합 디자인 시스템 아키텍처 총괄 및 토큰 파이프라인 자동화", 9.8, ink)
    txt(232, 568, "• 접근성 토큰 도입으로 QA 결함 42% 감소, 디자인-개발 핸드오프 2주→3일 단축", 9.8, soft)

    txt(44, 560, "프로토타이핑 & HTML/CSS", 10.5, ink)
    _draw_skill_dots(c, 44, 542, filled=4, total=5)

    # Band 4: Right Experience 2 interleaved with Left Languages
    txt(232, 532, "Studio Mono (2020–2023) · Senior Product Designer", 11.5, ink)
    txt(44, 502, "LANGUAGES", 10, soft)
    txt(232, 512, "• B2B 결제·정산 대시보드 리디자인 및 월간 활성 기업 고객 1.8배 성장 견인", 9.8, ink)
    txt(44, 482, "한국어 (원어민 · Native)", 9.5, ink)
    txt(232, 494, "• 다국어(한·영·일) 인터페이스 가이드라인 및 공통 컴포넌트 84종 설계", 9.8, soft)
    txt(44, 464, "English (Fluent · 업무 가능)", 9.5, soft)

    # Band 5: Right Education & Certifications interleaved with Left Tools
    txt(232, 450, "EDUCATION", 10, soft)
    txt(44, 424, "CERTIFICATIONS", 10, soft)
    txt(232, 430, "한국대학교 시각디자인학과 학사 (2016–2020)", 10.5, ink)
    txt(44, 404, "IAAP CPACC 접근성 인증", 9.5, ink)
    txt(232, 412, "인터랙션 디자인 및 타이포그래피 연구실 학부 연구생", 9.5, soft)
    txt(44, 386, "Figma Community Advocate", 9.5, soft)

    # 3. Running Footer (normal selectable text -> contaminates body in naive exports!)
    txt(28, 38, "Page 1 of 1 | Confidential Resume · 김민지 포트폴리오 2026", 8.5, soft)

    c.showPage()
    c.save()
    return out_path


if __name__ == "__main__":
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    target = os.path.join(root, "samples", "resume_2col_kr_en_source.pdf")
    generate_source_resume(target)
    print(f"Generated {target} ({os.path.getsize(target)} bytes)")
