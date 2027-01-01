# Readable PDF

**시각장애인이 스크린 리더로 PDF를 읽을 수 있도록 돕습니다.** 소식지를 읽다가 갑자기 옆 단으로 넘어간다면 배포 전에 문단 순서를 바로잡을 수 있습니다. 제목과 표를 표시하고 그림 설명도 넣을 수 있습니다.

[바로 사용하기](https://readable-pdf.dokkev.com/) · [English](README.md) · [접근성 검증 현황](ACCESSIBILITY.md)

시작 화면에서 **복지관 안내문**을 골라 보세요. 내 파일을 열지 않고도 시험할 수 있습니다.

[<img src="docs/buy-me-a-coffee.png" width="170" alt="Buy Me a Coffee에서 개발자 후원하기">](https://buymeacoffee.com/dokkev)

- **100% 브라우저에서 동작합니다.** 서버가 없습니다. 빌드한 앱은 보안 정책(CSP)으로 다른 서버로의 전송을 막습니다.
- **오프라인에서도 됩니다.** 한 번 열어 두면 인터넷 없이 쓸 수 있고, 앱으로 설치할 수도 있습니다(PWA).
- **한 건을 임시 보관합니다.** 다운로드 후에도 원본 PDF와 편집 내용이 이 브라우저에 남습니다. 공용 기기에서는 내려받은 파일을 확인한 뒤 보관본을 지워 주세요. 7일이 지난 보관본은 다음에 앱을 열 때 지웁니다.
- **공익을 위한 무료 오픈소스입니다.** 가입도 광고도 없습니다.

| 고치기 전 | 고친 뒤 |
|---|---|
| ![3단 소식지에서 빨간 점선이 옆 단으로 56번 건너뜁니다.](docs/before.png) | ![노란 선이 각 단을 위에서 아래로 따라갑니다. 옆 목록에서 줄을 고칠 수 있습니다.](docs/after.png) |

## 할 수 있는 일

- 읽는 순서를 눈으로 보거나 음성으로 듣고 순서를 바꿉니다.
- 제목과 표 머리글을 지정하고, 여러 줄을 그림 하나로 묶어 설명합니다.
- 빠진 줄을 넣거나 읽을 글을 고치고, 한국어와 영어 스캔 문서에서 글자를 인식합니다.
- 그림 설명이 비어 있는 곳을 찾고, 수정 내용을 되돌리거나 PDF로 내려받습니다.

Tab으로 줄을 찾아 Enter로 편집하세요. Shift와 위아래 화살표로 여러 줄을 선택하고 Alt와 위아래 화살표로 순서를 바꿉니다. 드래그가 어려우면 **누락된 영역 추가**에서 위치와 크기를 퍼센트로 입력하세요.

[접근성 문제 알리기](https://github.com/wlsdn93/readable-pdf/issues/new?template=accessibility.yml) 또는 [이메일로 제보하기](mailto:contact@dokkev.com). 예시 이름과 불편했던 점만 알려 주셔도 됩니다.

## 내 컴퓨터에서 개발하기

Node.js 22 이상이 필요합니다.

```bash
npm --prefix src/web ci
npm --prefix src/web run dev     # http://localhost:4173
npm --prefix src/web test
npm --prefix src/web run build   # src/web/dist에 정적 파일
```

오프라인과 보안 정책은 개발 서버가 아니라 빌드한 앱에서 켜집니다.

## 아직 부족한 점

- **스크린 리더 사용자의 검증을 받지 못했습니다.** NVDA, 센스리더, VoiceOver로 써 본 경험이 가장 필요합니다.
- **일부 파일은 아직 그림으로 저장됩니다.** 글자를 태그에 잇지 못하면 모든 쪽이 그림으로 바뀌어 크게 확대하면 흐려집니다. 저장할 때 알려 줍니다. 한글(HWP)에서 만든 공고문은 시험한 두 건 모두 글자 그대로 저장됩니다. Chrome에서 인쇄한 PDF는 아직 그렇지 않습니다.
- **스캔한 쪽을 읽은 결과(OCR)에는 틀린 글자가 있습니다.** 예시 3쪽을 기울고 흐린 스캔본으로 바꿔 시험했을 때 글자의 약 99%가 맞았습니다. 실제 문서는 다를 수 있고 손글씨는 읽지 못합니다. 읽은 쪽은 모두 사람이 확인하도록 목록에 올립니다.
- **OCR은 처음 한 번 약 33MB를 받고, 그 뒤로는 오프라인에서도 됩니다.** CPU로 읽으며 Apple Silicon Mac에서 쪽당 3~4초 걸렸습니다. 오래된 PC에서는 더 걸립니다.
- **고친 글을 읽지 않는 프로그램이 있습니다.** PDF 표준인 `ActualText`를 쓰는데 macOS 미리보기는 이를 무시합니다. 추가한 줄과 바꾼 순서는 반영됩니다.
- **검사기를 통과해도 읽기 쉽다는 뜻은 아닙니다.** 순서와 설명은 사람이 확인해야 합니다.

잘못 읽는 문서를 알려 주시거나 번역을 더하려면 [CONTRIBUTING.md](CONTRIBUTING.md)를 봐 주세요. 라이선스는 [AGPL-3.0-or-later](LICENSE)입니다.

[참여 약속](CODE_OF_CONDUCT.md) · [보안 문제 제보](SECURITY.md) · [함께 쓰는 소프트웨어](THIRD_PARTY_NOTICES.md)

## 개발 후원

[<img src="docs/buy-me-a-coffee.png" width="170" alt="Buy Me a Coffee에서 개발자 후원하기">](https://buymeacoffee.com/dokkev)

보내 주시는 커피 한 잔이 Readable PDF를 꾸준히 고치는 데 힘이 됩니다. 후원 여부와 관계없이 모든 기능을 무료로 쓸 수 있습니다. GitHub에서 별을 눌러 주시면 다른 분들이 프로젝트를 찾는 데 도움이 됩니다.

문의: [contact@dokkev.com](mailto:contact@dokkev.com). 개인정보가 있는 문서는 보내지 말아 주세요.
