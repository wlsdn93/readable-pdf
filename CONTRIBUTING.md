# Contributing

You do not need to write code. **Experience from people who use screen readers, magnifiers, or braille displays** is what this project needs most.

- **A document reads wrong?** Open an issue with what kind of document it is, how it was read, and how it should be read. **Never attach a PDF with personal information.** Issues are public.
- **Add a language.** Copy `en` in `src/web/src/i18n.js`, translate it, and add its name to `LANGS`. `npm --prefix src/web test` checks that nothing is missing. Japanese and Spanish have not been reviewed by native speakers yet; corrections are welcome.
- **Change code.** Add a test in `src/web/test/` when you change reading order or saving. Try interface changes with the keyboard only.

Principles: never invent a description, never silently lose text, never claim a document is fine when a person has not checked it, never send files anywhere. Changes that loosen the CSP in `vite.config.js` are not accepted. Contributions are licensed under AGPL-3.0-or-later.

Questions, or a security problem you would rather not post publicly: contact@dokkev.com

---

# 함께 만들기

코드를 쓰지 않아도 기여할 수 있습니다. **스크린 리더, 확대기, 점자 단말기를 실제로 쓰는 분의 경험**이 이 프로젝트에 가장 필요합니다.

## 잘못 읽는 문서를 알려 주세요

이슈에 다음을 적어 주세요.

- 어떤 문서인지 (예: 3단 소식지, 병합된 칸이 있는 신청서)
- 어떻게 읽혔고, 어떻게 읽혀야 하는지
- 쓰는 운영체제, PDF 프로그램, 스크린 리더와 버전

**개인정보가 있는 PDF는 올리지 마세요.** 이슈는 누구나 볼 수 있습니다. 내용을 지운 사본이나 비슷한 구조로 새로 만든 문서를 올려 주세요.

## 코드를 고칠 때

```bash
npm --prefix src/web ci
npm --prefix src/web run dev     # http://localhost:4173
npm --prefix src/web test
npm --prefix src/web run build
```

- 읽기 순서나 저장 방식을 바꾸면 `src/web/test/`에 그 경우를 테스트로 남겨 주세요.
- 화면을 바꾸면 키보드만으로, 그리고 가능하면 스크린 리더로 써 본 결과를 풀 리퀘스트에 적어 주세요.

## 지키는 원칙

1. **지어내지 않습니다.** 모르는 이미지 설명을 그럴듯하게 채우지 않고, 비어 있다고 알립니다.
2. **잃어버리지 않습니다.** 읽어야 할 글자를 태그에 잇지 못하면 조용히 넘기지 않습니다.
3. **통과했다고 단정하지 않습니다.** 자동 검사가 잡지 못하는 문제는 사람이 확인하도록 안내합니다.
4. **파일을 밖으로 보내지 않습니다.** 문서를 서버로 보내는 기능이나 분석 도구를 넣지 않습니다. `vite.config.js`의 보안 정책(CSP)을 느슨하게 하는 변경은 받지 않습니다.

기여한 코드는 이 프로젝트와 같은 AGPL-3.0-or-later로 배포됩니다.

## Accessibility testing / 접근성 시험

[Try a sample and report what happened / 예시로 시험하고 결과 알리기](ACCESSIBILITY.md)

Please add the browser checks below after building if you change the interface, downloads or drafts. 화면, 다운로드, 보관 기능을 바꾸면 빌드 후 아래 시험을 실행해 주세요.

```sh
cd src/web
npx playwright install --only-shell chromium
npm run test:browser
```

[Community guidelines / 참여 약속](CODE_OF_CONDUCT.md) · [Private security reports / 보안 제보](SECURITY.md)
