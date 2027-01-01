"""
Dual-Layer PDF 기준선 생성기 (ISO 32000-1)
- 시각 레이어(2단 레이아웃 + 벡터 숙련도 바)는 0px 유지
- 장식/바닥글은 순수 벡터(텍스트 0B), 시각 그래프 위에 3 Tr 비가시 텍스트 배치
"""
import os

OUT_DIR = os.path.join(os.path.dirname(__file__), "out")
os.makedirs(OUT_DIR, exist_ok=True)


def build_dual_layer_sample() -> bytes:
    stream = (
        b"q 0.94 0.96 0.96 rg 30 480 180 310 re f Q\n"
        b"BT /F2 20 Tf 1 0 0 1 240 760 Tm (MINJI KIM) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 240 740 Tm (Senior Product Designer) Tj ET\n"
        b"BT /F2 11 Tf 1 0 0 1 44 750 Tm (CONTACT) Tj ET\n"
        b"BT /F1 10 Tf 1 0 0 1 44 734 Tm (minji@example.com) Tj ET\n"
        b"BT /F2 11 Tf 1 0 0 1 240 700 Tm (EXPERIENCE) Tj ET\n"
        b"BT /F1 11 Tf 1 0 0 1 240 682 Tm (Acme Corp 2023-2026) Tj ET\n"
        b"BT /F1 10 Tf 1 0 0 1 240 666 Tm (Led design system for 12 products.) Tj ET\n"
        b"BT /F2 11 Tf 1 0 0 1 44 690 Tm (SKILLS) Tj ET\n"
        b"BT /F1 10 Tf 1 0 0 1 44 674 Tm (Figma) Tj ET\n"
        # 시각 숙련도 바 (순수 벡터) + 동일 좌표 3 Tr 비가시 의미 텍스트
        b"q 0.08 0.12 0.14 rg 44 656 8 8 re f 56 656 8 8 re f 68 656 8 8 re f 80 656 8 8 re f 92 656 8 8 re S Q\n"
        b"BT /F1 8 Tf 3 Tr 1 0 0 1 44 656 Tm (Proficiency: 4/5) Tj 0 Tr ET\n"
        # 바닥 구분선 (순수 벡터, 텍스트 스트림 없음)
        b"q 0.76 0.80 0.81 RG 0.8 w 30 440 m 565 440 l S Q\n"
    )
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
        f"<< /Length {len(stream)} >>\nstream\n".encode("ascii") + stream + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for idx, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out.extend(f"{idx} 0 obj\n".encode("ascii") + body + b"\nendobj\n")
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects)+1}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(objects)+1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


if __name__ == "__main__":
    out_path = os.path.join(OUT_DIR, "dual_layer_baseline.pdf")
    with open(out_path, "wb") as f:
        f.write(build_dual_layer_sample())
    print(f"Wrote {out_path} ({os.path.getsize(out_path)} bytes)")
