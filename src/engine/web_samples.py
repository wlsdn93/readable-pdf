"""
웹앱 예시 문서 3종을 만든다. 지명, 기관, 사람, 전화번호는 모두 가상이다.

  welfare-programs.pdf    복지관 안내문   사이드바 + 본문, 설명 없는 약도 이미지
  town-newsletter.pdf     마을 소식지     3단 기사, 설명 없는 그림
  vaccination-notice.pdf  예방접종 안내   2쪽, 2단 본문 + 일정표

디자인 도구가 내보낸 PDF처럼, 글자를 단 순서가 아니라 화면 높이 순서로 기록한다.
그래서 고치기 전에는 스크린 리더가 단 사이를 건너뛰며 읽는다.

글꼴은 나눔고딕(SIL OFL 1.1)이다. macOS에서는 자동으로 찾고, 다른 환경에서는 경로를 지정한다.
  SAMPLE_FONT=NanumGothic.ttf SAMPLE_FONT_BOLD=NanumGothicBold.ttf python src/engine/web_samples.py
"""
from __future__ import annotations

import glob
import io
import os

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

W, H = A4
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "src", "web", "public", "samples")


def find_fonts():
    """(경로, ttc 안의 번호)를 보통, 굵게 순서로 돌려준다."""
    reg = os.environ.get("SAMPLE_FONT")
    if reg:
        return (reg, 0), (os.environ.get("SAMPLE_FONT_BOLD", reg), 0)
    found = glob.glob("/System/Library/AssetsV2/com_apple_MobileAsset_Font*/*/AssetData/NanumGothic.ttc")
    if not found:
        raise SystemExit("나눔고딕을 찾지 못했습니다. SAMPLE_FONT와 SAMPLE_FONT_BOLD로 경로를 지정하세요.")
    faces = {}
    for i in range(8):
        try:
            faces[ImageFont.truetype(found[0], 10, index=i).getname()[1]] = i
        except OSError:
            break
    return (found[0], faces["Regular"]), (found[0], faces["Bold"])


REG, BOLD = find_fonts()
pdfmetrics.registerFont(TTFont("R", REG[0], subfontIndex=REG[1]))
pdfmetrics.registerFont(TTFont("B", BOLD[0], subfontIndex=BOLD[1]))


class Page:
    """도형은 바로 그리고, 글자는 모았다가 위에서 아래 순서로 기록한다."""

    def __init__(self, c: canvas.Canvas):
        self.c = c
        self.texts = []

    def text(self, x, y, s, size=10, color="#1c2430", bold=False):
        self.texts.append((x, y, s, size, color, bold))

    def para(self, x, y, lines, size=10, lead=16.5, color="#1c2430"):
        for i, s in enumerate(lines):
            self.text(x, y - i * lead, s, size, color)
        return y - len(lines) * lead

    def rect(self, x, y, w, h, fill):
        self.c.setFillColor(HexColor(fill))
        self.c.rect(x, y, w, h, stroke=0, fill=1)

    def line(self, x1, y1, x2, y2, color, width=0.8):
        self.c.setStrokeColor(HexColor(color))
        self.c.setLineWidth(width)
        self.c.line(x1, y1, x2, y2)

    def image(self, im, x, y, w, h):
        buf = io.BytesIO()
        im.save(buf, "PNG")
        buf.seek(0)
        self.c.drawImage(ImageReader(buf), x, y, w, h)

    def done(self):
        for x, y, s, size, color, bold in sorted(self.texts, key=lambda t: (-t[1], t[0])):
            self.c.saveState()
            self.c.setFillColor(HexColor(color))
            self.c.setFont("B" if bold else "R", size)
            self.c.drawString(x, y, s)
            self.c.restoreState()
        self.c.showPage()


def new_doc(name, title):
    os.makedirs(OUT, exist_ok=True)
    c = canvas.Canvas(os.path.join(OUT, name), pagesize=A4, invariant=1)
    c.setTitle(title)
    return c


def map_image():
    """복지관 약도. 글자가 그림 안에만 있어 설명을 쓰지 않으면 스크린 리더는 읽을 수 없다."""
    s = 4
    im = Image.new("RGB", (152 * s, 150 * s), "#e6ece4")
    d = ImageDraw.Draw(im)
    f = ImageFont.truetype(REG[0], 9 * s, index=REG[1])
    fb = ImageFont.truetype(BOLD[0], 9 * s, index=BOLD[1])

    def box(a, b, e, g, **k):
        d.rectangle((a * s, b * s, e * s, g * s), **k)

    box(0, 92, 152, 114, fill="#ffffff")
    box(30, 0, 48, 150, fill="#ffffff")
    box(56, 8, 146, 40, fill="#cfdccb")
    d.text((84 * s, 18 * s), "가온공원", font=f, fill="#2c4a35", anchor="la")
    box(58, 50, 120, 84, fill="#1f6b4a")
    d.text((89 * s, 67 * s), "복지관", font=fb, fill="#ffffff", anchor="mm")
    d.ellipse((31 * s, 95 * s, 47 * s, 111 * s), fill="#c2410c")
    d.text((39 * s, 103 * s), "M", font=fb, fill="#ffffff", anchor="mm")
    d.text((54 * s, 103 * s), "가온역 2번 출구", font=f, fill="#1c2430", anchor="lm")
    d.line([(39 * s, 94 * s), (39 * s, 67 * s), (56 * s, 67 * s)], fill="#c2410c", width=2 * s)
    return im


def garden_image():
    """마을 텃밭 그림."""
    s = 4
    im = Image.new("RGB", (155 * s, 128 * s), "#f6dfae")
    d = ImageDraw.Draw(im)
    d.ellipse((104 * s, 14 * s, 134 * s, 44 * s), fill="#e8743b")
    d.ellipse((-50 * s, 46 * s, 95 * s, 170 * s), fill="#8fae7a")
    d.ellipse((50 * s, 56 * s, 220 * s, 190 * s), fill="#6b9467")
    d.rectangle((0, 90 * s, 155 * s, 128 * s), fill="#6d4a35")
    for row, y in enumerate((99, 112, 125)):
        for x in range(8 + row * 5, 155, 21):
            d.line([(x * s, y * s), (x * s, (y - 8) * s)], fill="#dfeccb", width=s)
            d.ellipse(((x - 6) * s, (y - 12) * s, x * s, (y - 7) * s), fill="#b9d88f")
            d.ellipse((x * s, (y - 14) * s, (x + 6) * s, (y - 9) * s), fill="#b9d88f")
    d.rectangle((22 * s, 54 * s, 50 * s, 80 * s), fill="#fbf4e4")
    d.polygon([(17 * s, 55 * s), (36 * s, 38 * s), (55 * s, 55 * s)], fill="#a63d2f")
    d.rectangle((32 * s, 65 * s, 40 * s, 80 * s), fill="#6d4a35")
    return im


def welfare():
    c = new_doc("welfare-programs.pdf", "가온복지관 봄 학기 프로그램 안내")
    p = Page(c)
    green, pale, soft = "#17593c", "#e9f0e6", "#465348"
    p.rect(0, 0, 204, H, pale)
    p.rect(228, 738, W - 228, 6, green)

    x = 28
    p.text(x, 766, "가온복지관", 15, green, True)
    for y, head, lines in [
        (700, "신청 기간", ["2월 15일 월요일부터", "2월 26일 금요일까지"]),
        (622, "신청 방법", ["1층 안내 창구 방문 또는", "전화 02-000-0100", "대리 신청도 받습니다"]),
        (528, "이용 시간", ["평일 오전 9시 ~ 오후 6시", "점심시간에도 문을 엽니다", "토요일과 공휴일은 쉽니다"]),
        (434, "이동 지원", ["가온역에서 복지관까지", "안내 도우미가 동행합니다", "하루 전까지 전화로 예약"]),
        (340, "찾아오는 길", ["가온역 2번 출구에서 3분"]),
    ]:
        p.text(x, y, head, 12, green, True)
        p.para(x, y - 20, lines, 9.8, 16)
    p.image(map_image(), x, 142, 152, 150)

    x = 232
    p.text(x, 762, "봄 학기 프로그램 안내", 25, "#1c2430", True)
    p.para(x, 710, ["3월부터 5월까지 열두 주 동안 진행합니다. 처음 오시는 분도", "환영합니다. 모든 수업에 점자 자료와 음성 자료가 있습니다."], 10.3, 17)
    y = 654
    for head, when, lines in [
        ("스마트폰 음성 기능 배우기", "월요일 오전 10시, 3층 배움방, 정원 8명", ["화면을 읽어 주는 기능으로 전화, 문자, 길 찾기를 익힙니다.", "쓰던 휴대전화를 가져오세요."]),
        ("손끝으로 읽는 점자 첫걸음", "화요일 오후 2시, 2층 점자방, 정원 6명", ["자음과 모음부터 시작해 짧은 글을 읽습니다.", "점자판과 점필은 빌려 드립니다."]),
        ("함께 걷는 아침 산책", "수요일 오전 9시 30분, 1층 현관, 정원 12명", ["짝과 끈을 나눠 잡고 가온공원을 한 바퀴 걷습니다.", "비가 오면 강당에서 체조를 합니다."]),
        ("소리로 보는 영화", "목요일 오후 3시, 지하 강당, 정원 40명", ["화면 해설이 있는 영화를 함께 봅니다.", "보호자와 안내견도 들어올 수 있습니다."]),
        ("흙으로 빚는 그릇", "금요일 오후 1시, 4층 공방, 정원 10명", ["손의 감각으로 컵과 접시를 만듭니다.", "재료비 만 원은 첫날 냅니다."]),
    ]:
        p.line(x, y + 24, W - 36, y + 24, "#b7c4b5")
        p.text(x, y, head, 13.5, "#1c2430", True)
        p.text(x, y - 20, when, 9.8, green, True)
        p.para(x, y - 39, lines, 10, 16.5)
        y -= 98
    p.line(x, y + 24, W - 36, y + 24, "#b7c4b5")
    p.text(x, y, "비용과 문의", 13.5, "#1c2430", True)
    p.para(x, y - 21, ["재료비가 적힌 수업 외에는 무료입니다.", "궁금한 점은 배움지원팀 02-000-0123으로 전화해 주세요."], 10, 16.5)
    p.text(232, 28, "가온복지관 2027년 봄 학기 안내문", 8.5, soft)
    p.done()
    c.save()


def newsletter():
    c = new_doc("town-newsletter.pdf", "가온마을 소식 4월호")
    p = Page(c)
    red = "#a33a22"
    p.rect(0, 716, W, H - 716, red)
    p.text(36, 766, "가온마을 소식", 34, "#ffffff", True)
    p.text(36, 736, "2027년 4월호, 가온동 주민자치회가 만들고 나눕니다", 10.3, "#ffffff")
    cols = [36, 220, 404]
    for x in (206, 390):
        p.line(x, 64, x, 690, "#d8c5bd")

    def col(x, y, arts):
        for head, lines in arts:
            p.text(x, y, head, 13, red, True)
            y = p.para(x, y - 23, lines, 9.8, 17.2) - 21
        return y

    col(cols[0], 676, [
        ("횡단보도에 소리가 생겼어요", ["가온초등학교 앞 횡단보도에", "음성 신호기가 놓였습니다.", "초록불이 켜지면 새소리가", "나고, 남은 시간을 말로", "알려 줍니다. 단추는 기둥", "오른쪽 허리 높이에 있습니다."]),
        ("보도블록 공사 안내", ["4월 7일부터 18일까지", "시장길 보도를 고칩니다.", "끊어진 점자블록도 이번에", "모두 잇습니다. 공사하는 동안", "안내원이 길 양쪽에서", "통행을 돕습니다."]),
        ("쓰레기 배출 요일 변경", ["재활용품은 화요일과 금요일", "저녁 7시 이후에 내놓아", "주세요. 음식물은 날마다", "내놓을 수 있습니다.", "골목 입구 대신 집 앞에", "두면 됩니다."]),
    ])
    col(cols[1], 676, [
        ("작은도서관이 넓어졌습니다", ["두 달 공사를 마치고", "3월 24일 다시 열었습니다.", "문턱을 없애고 복도를", "넓혔습니다. 큰 글자 책", "삼백 권과 소리책 기기", "다섯 대를 새로 들였습니다."]),
        ("이웃을 소개합니다", ["시장길 꽃집 박하늘 씨는", "손님에게 꽃의 향과 촉감을", "말로 설명합니다.", "눈으로 고르지 않아도", "마음에 드는 꽃을 찾을 수", "있다며 웃었습니다."]),
        ("4월 주민회의", ["4월 14일 수요일 저녁 7시,", "주민센터 2층 회의실입니다.", "놀이터 고치는 일을", "이야기합니다. 수어 통역과", "문자 통역이 있습니다.", "누구나 오실 수 있습니다."]),
    ])
    y = col(cols[2], 676, [
        ("무료 법률 상담", ["매주 목요일 오후 2시부터", "5시까지 주민센터 1층에서", "변호사가 상담합니다.", "전화 02-000-0200으로", "미리 예약해 주세요."]),
        ("우리 동네 벼룩시장", ["4월 24일 토요일 오전 10시,", "가온공원 잔디밭입니다.", "안 쓰는 물건을 가져와", "나누거나 팔 수 있습니다.", "자리 신청은 4월 20일까지", "받습니다."]),
        ("텃밭 이웃을 찾습니다", ["공원 옆 텃밭 열 자리를", "나눕니다. 높이를 올린", "화단도 두 자리 있어", "앉아서 가꿀 수 있습니다."]),
    ])
    p.image(garden_image(), cols[2], y - 112, 155, 128)
    p.text(36, 30, "가온마을 소식 4월호 1쪽, 문의 02-000-0210", 8.5, "#5a4a44")
    p.done()
    c.save()


def vaccination():
    c = new_doc("vaccination-notice.pdf", "어르신 독감 예방접종 안내")
    blue, ink, soft = "#1d4e89", "#1c2430", "#4b5768"
    p = Page(c)
    p.rect(0, 800, W, H - 800, blue)
    p.text(40, 820, "가온시 보건소", 9.5, "#ffffff", True)
    p.text(40, 738, "어르신 독감 예방접종 안내", 27, ink, True)
    p.para(40, 706, ["65세 이상 가온시민은 무료로 맞을 수 있습니다. 아래 내용을 읽고 가까운 곳으로 오세요."], 10.4)
    p.line(40, 682, W - 40, 682, blue, 2)
    left, right = 40, 314

    def col(x, secs):
        y = 648
        for head, lines in secs:
            p.text(x, y, head, 13.5, blue, True)
            y = p.para(x, y - 24, lines, 10.3, 18) - 24

    col(left, [
        ("누가 맞나요", ["1962년 12월 31일 이전에 태어난", "가온시민이면 누구나 맞습니다.", "주민등록이 다른 지역이어도", "실제로 가온시에 살면 됩니다."]),
        ("언제 맞나요", ["10월 11일부터 12월 17일까지입니다.", "75세 이상은 첫 주에 먼저 맞습니다.", "날짜와 장소는 다음 쪽 일정표를", "확인하세요."]),
        ("무엇을 가져가나요", ["신분증 하나만 있으면 됩니다.", "주민등록증, 운전면허증,", "복지카드를 쓸 수 있습니다.", "먹는 약이 있으면 약 봉투도", "함께 가져오세요."]),
        ("거동이 불편하다면", ["간호사가 집으로 찾아갑니다.", "02-000-0300으로 전화해", "방문 접종을 신청하세요."]),
    ])
    col(right, [
        ("맞기 전에 꼭 말해 주세요", ["지금 열이 나거나 몸이 아플 때", "달걀이나 약에 알레르기가 있을 때", "전에 예방주사를 맞고 크게", "아팠던 적이 있을 때"]),
        ("맞은 뒤에는", ["접종한 곳에서 20분 동안 쉬세요.", "그날은 목욕과 힘든 운동을", "하지 않는 것이 좋습니다.", "팔이 붓고 아픈 것은 보통 이틀", "안에 가라앉습니다."]),
        ("바로 병원에 가야 할 때", ["숨쉬기가 힘들 때", "얼굴이나 입술이 부을 때", "39도가 넘는 열이 이어질 때", "급하면 119에 전화하세요."]),
        ("더 궁금하다면", ["보건소 예방접종실 02-000-0310", "평일 오전 9시부터 오후 6시까지", "이 안내문의 점자본과 음성본도", "전화로 신청할 수 있습니다."]),
    ])
    p.text(40, 28, "가온시 보건소 예방접종 안내 1쪽", 8.5, soft)
    p.done()

    p = Page(c)
    p.rect(0, 800, W, H - 800, blue)
    p.text(40, 820, "가온시 보건소", 9.5, "#ffffff", True)
    p.text(40, 738, "동네별 접종 일정표", 21, ink, True)
    xs = [40, 118, 184, 300, 400, 496]
    rows = [
        ["날짜", "요일", "장소", "시간", "대상", "정원"],
        ["10월 11일", "월요일", "가온동 주민센터", "오전 9시", "75세 이상", "120명"],
        ["10월 12일", "화요일", "솔밭동 주민센터", "오전 9시", "75세 이상", "120명"],
        ["10월 13일", "수요일", "한빛동 주민센터", "오전 9시", "75세 이상", "100명"],
        ["10월 14일", "목요일", "나루동 경로당", "오전 10시", "75세 이상", "60명"],
        ["10월 18일", "월요일", "가온동 주민센터", "오전 9시", "65세 이상", "150명"],
        ["10월 19일", "화요일", "솔밭동 주민센터", "오전 9시", "65세 이상", "150명"],
        ["10월 20일", "수요일", "한빛동 주민센터", "오전 9시", "65세 이상", "130명"],
        ["10월 21일", "목요일", "나루동 경로당", "오전 10시", "65세 이상", "80명"],
        ["10월 25일", "월요일", "가온시 보건소", "오전 9시", "65세 이상", "200명"],
        ["11월 8일", "월요일", "가온시 보건소", "오후 1시", "65세 이상", "200명"],
        ["12월 6일", "월요일", "가온시 보건소", "오후 1시", "65세 이상", "200명"],
    ]
    y = 692
    p.rect(40, y - 12, W - 80, 32, "#dfe9f4")
    for i, row in enumerate(rows):
        for x, s in zip(xs, row):
            p.text(x + 6, y, s, 10.2, blue if i == 0 else ink, i == 0)
        p.line(40, y - 12, W - 40, y - 12, "#a9b9cb")
        y -= 32
    p.para(40, y - 16, ["정원이 차면 그날 접종을 마칩니다. 못 맞은 분은 12월 17일까지 보건소로 오세요.", "비나 눈이 많이 오면 일정이 바뀔 수 있으니 02-000-0310으로 확인하세요."], 10.3, 19)
    p.text(40, 28, "가온시 보건소 예방접종 안내 2쪽", 8.5, soft)
    p.done()
    c.save()


def garden_guide():
    """한국어를 모르는 사람을 위한 영어 예시. 사이드바, 그림, 일정표가 아닌 2단 본문."""
    c = new_doc("community-garden.pdf", "Riverside Community Garden guide")
    p = Page(c)
    green, pale, soft = "#17593c", "#e9f0e6", "#465348"
    p.rect(0, 0, 204, H, pale)
    p.rect(228, 738, W - 228, 6, green)
    x = 28
    p.text(x, 766, "Riverside Garden", 15, green, True)
    for y, head, lines in [
        (700, "Open hours", ["Every day, 7 am to sunset", "Closed in January"]),
        (622, "How to join", ["Ask at the front gate or", "call 555-0100", "No fee, no waiting list"]),
        (528, "Getting here", ["Bus 12 to River Street", "Step-free path from the", "stop to the front gate"]),
        (434, "Need a hand?", ["Volunteers can guide you", "around the garden on", "Tuesdays and Saturdays"]),
    ]:
        p.text(x, y, head, 12, green, True)
        p.para(x, y - 20, lines, 9.8, 16)
    p.image(garden_image(), x, 236, 152, 125)
    x = 232
    p.text(x, 762, "Grow something this spring", 24, "#1c2430", True)
    p.para(x, 710, ["The garden belongs to everyone in the neighborhood. You do", "not need any experience, tools, or seeds to get started."], 10.3, 17)
    y = 654
    for head, when, lines in [
        ("Raised beds", "Twelve beds near the front gate", ["Each bed is waist high, so you can work sitting down.", "Labels are in large print and braille."]),
        ("Scent path", "Along the east wall", ["Follow the handrail past mint, lavender, and rosemary.", "You are welcome to touch and smell everything."]),
        ("Seed library", "In the blue shed", ["Take up to five packets for free.", "Bring seeds back after the harvest if you can."]),
        ("Saturday workshop", "10 am, under the oak tree", ["Learn to sow, water, and compost in one hour.", "Sign language interpreting on the first Saturday."]),
        ("Shared harvest", "Fridays at 4 pm", ["Pick what is ripe and take some home.", "The rest goes to the community kitchen."]),
    ]:
        p.line(x, y + 24, W - 36, y + 24, "#b7c4b5")
        p.text(x, y, head, 13.5, "#1c2430", True)
        p.text(x, y - 20, when, 9.8, green, True)
        p.para(x, y - 39, lines, 10, 16.5)
        y -= 98
    p.text(232, 28, "Riverside Community Garden, spring guide", 8.5, soft)
    p.done()
    c.save()


if __name__ == "__main__":
    garden_guide()
    welfare()
    newsletter()
    vaccination()
    for f in ("community-garden", "welfare-programs", "town-newsletter", "vaccination-notice"):
        path = os.path.join(OUT, f + ".pdf")
        print(f"{f}.pdf {os.path.getsize(path):,} bytes")
