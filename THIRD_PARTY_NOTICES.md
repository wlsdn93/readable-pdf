# 함께 쓰는 소프트웨어와 자료

이 프로젝트의 코드는 AGPL-3.0-or-later로 배포합니다. 아래 구성 요소는 각자의 라이선스를 따릅니다.

## 웹앱

| 이름 | 라이선스 | 쓰임 |
|---|---|---|
| [MuPDF.js](https://www.npmjs.com/package/mupdf) | AGPL-3.0-or-later | PDF 읽기와 쓰기 |
| [PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0 | 화면 표시와 글자 추출 |
| [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web) | MIT | 글자 읽기(OCR) 실행 |
| [PP-OCRv5 mobile det](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx), [korean PP-OCRv5 mobile rec](https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx) (PaddlePaddle) | Apache-2.0 | 글자 위치 찾기와 읽기. `src/web/public/ocr/`에 원본 그대로 포함 |
| PDF.js CMap 파일 | `src/web/public/pdfjs/cmaps/LICENSE` | 한중일 글자 변환 |
| Foxit 글꼴 | `src/web/public/pdfjs/standard_fonts/LICENSE_FOXIT` | 기본 글꼴 대체 |
| Liberation 글꼴 | `src/web/public/pdfjs/standard_fonts/LICENSE_LIBERATION` | 기본 글꼴 대체 |
| [Vite](https://vite.dev) | MIT | 개발과 빌드 |

Buy Me a Coffee 로고는 Buy Me a Coffee의 상표이며, 후원 링크에만 씁니다.

## 예시 문서

`src/web/public/samples/`의 PDF에는 나눔고딕의 일부 글자가 들어 있습니다. 나눔고딕은 네이버가 만들고 SIL Open Font License 1.1로 배포하는 글꼴입니다.

## Python 도구

| 이름 | 라이선스 |
|---|---|
| PyMuPDF | AGPL-3.0 또는 Artifex 상용 라이선스 |
| ReportLab | BSD |
| pypdf | BSD-3-Clause |
| pdfminer.six | MIT |
| Pillow | MIT-CMU |
| NumPy | BSD-3-Clause 외 |
| fontTools | MIT |

검사에 쓰는 [veraPDF corpus](https://github.com/veraPDF/veraPDF-corpus)는 CC BY 4.0이며 이 저장소에 포함하지 않습니다.
