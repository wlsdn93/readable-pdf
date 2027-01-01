# Accessibility checks / 접근성 검증 현황

[Try a sample / 예시 열기](https://readable-pdf.dokkev.com/) · [Report a barrier / 접근성 문제 알리기](https://github.com/wlsdn93/readable-pdf/issues/new?template=accessibility.yml) · [Email / 이메일](mailto:contact@dokkev.com)

## What has been checked / 확인한 범위

2027-01-01 · Chromium · Korean interface · [Browser tests](src/web/test/browser.mjs)

- Keyboard operation, reading order, undo, running OCR on a keyboard-defined area, protecting a separate draft in another tab, downloading a PDF, recovery after a simulated blocked download and explicit draft deletion. The tests also run axe-core on selected screens and check for horizontal overflow at 320 CSS pixels.
- 키보드 조작, 읽기 순서 변경과 실행 취소, 영역 지정과 OCR 실행, 다른 탭의 별도 보관본 보호, PDF 다운로드, 다운로드 차단 모의 시험 후 복구, 보관본 삭제를 확인합니다. 주요 화면에서 axe-core 검사를 실행하고 너비 320 CSS 픽셀에서 가로 넘침을 확인합니다.
- [Document tests / 문서 시험](src/web/test/samples.test.js) cover reading order, text, tables, images and OCR. Automated checks do not establish WCAG conformance or whether a reader can use a saved PDF. 자동 검사만으로 실제 이용 가능 여부나 표준 준수를 보장할 수 없습니다.

## Assistive technology / 보조기기

— means no user test result recorded. 대시는 아직 사용자 시험 기록이 없다는 뜻입니다.

| Environment / 환경 | Editor / 편집기 | Saved PDF / 저장한 PDF |
|---|---|---|
| Windows + NVDA | — | — |
| Windows + 센스리더 | — | — |
| Windows + JAWS | — | — |
| macOS + VoiceOver | — | — |
| iOS + VoiceOver | — | — |
| Android + TalkBack | — | — |

## Try one task / 한 가지씩 시험하기

1. Open the Community garden guide in English or 복지관 안내문 in Korean. Use Tab and Enter to open a sample. Try changing a line with Alt + ↑ or ↓, then undo with Ctrl or Cmd + Z. Was the new position clear?
2. Download the PDF. Open it in your usual PDF reader and find a heading and its related information. Did the reader jump between columns? Report the editor and saved file separately.
3. Include the date, sample, browser or PDF viewer, operating system and assistive technology versions if known. A short description is enough. Leave out private material.

1. 한국어 화면에서 Tab과 Enter로 복지관 안내문을 여세요. 줄 목록에서 Alt와 위아래 화살표로 순서를 바꾸고 Ctrl 또는 Cmd와 Z로 되돌려 보세요. 어느 줄로 옮겨졌는지 알 수 있었나요?
2. 내려받은 PDF를 평소 쓰는 프로그램으로 열고 제목과 그 아래 정보를 찾아보세요. 옆 단으로 갑자기 넘어가지는 않나요? 편집기에서 생긴 문제와 저장한 파일에서 생긴 문제를 구분해 주세요.
3. 날짜, 예시 이름, 사용한 브라우저나 PDF 프로그램, 운영체제와 보조기기 버전을 아는 만큼만 알려 주세요. 개인정보나 원본 문서는 필요하지 않습니다.

## Known limits / 알려진 한계

OCR may misread text. Some PDF readers, including macOS Preview, ignore corrected text supplied via ActualText. Entering an area by percentage still requires knowing its position. A person should check the reading order and image descriptions.

OCR은 글자를 잘못 읽을 수 있고 macOS 미리보기 등 일부 프로그램은 ActualText로 고친 글을 무시합니다. 키보드로 영역을 지정하려면 위치를 알아야 합니다. 읽는 순서와 그림 설명은 사람이 확인해야 합니다.
