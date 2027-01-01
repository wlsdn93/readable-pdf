# Readable PDF

**Help blind readers follow a PDF with a screen reader.** If a newsletter jumps from one column to another, you can put the paragraphs back in order before sharing it. You can also mark headings, fix tables and describe images.

[Open Readable PDF](https://readable-pdf.dokkev.com/) · [한국어 안내](README.ko.md) · [Accessibility checks](ACCESSIBILITY.md)

Try the Community garden guide on the start page without opening a personal file.

[<img src="docs/buy-me-a-coffee.png" width="170" alt="Buy Me a Coffee">](https://buymeacoffee.com/dokkev)

- **Runs 100% in your browser.** There is no server. Builds ship with a security policy (CSP) that blocks sending anything to other servers.
- **Works offline.** Open it once and it keeps working without a connection. You can install it as an app (PWA).
- **One local draft.** The original PDF and edits stay in this browser even after downloading. On a shared computer, check the downloaded file and delete the draft before leaving. The app clears drafts older than seven days when it next opens.
- **Free and open source, for the public good.** No sign-up, no ads.

| Original | Fixed |
|---|---|
| ![A newsletter with a red dashed line zigzagging between three columns. The heading says it jumps between columns 56 times.](docs/before.png) | ![The same newsletter with yellow paths running straight down each column in order, next to an editable list of lines.](docs/after.png) |

## What you can do

- See the order a screen reader follows, drawn on the page
- Get a short list of things to fix, such as images without descriptions
- Click text on the page, or drag around several lines, to select them
- Drag lines to reorder them, and change headings, text, and images
- Edit the text that is read aloud, add lines, or draw a box to add something that was not recognized
- Group a diagram and describe it as one image
- Read scanned pages (OCR) in Korean and English, on your own computer
- Listen to the result, and undo anything

Use Tab to reach a line and Enter to edit it. Shift + ↑ or ↓ selects a range. Alt + ↑ or ↓ moves it. To add missing content without dragging, choose **Add a missing area** and enter its position and size as percentages of the page.

[Report an accessibility issue](https://github.com/wlsdn93/readable-pdf/issues/new?template=accessibility.yml) or [email us](mailto:contact@dokkev.com) without a GitHub account. Public reports need no private files.

## Run it

Needs Node.js 22 or later.

```bash
npm --prefix src/web ci
npm --prefix src/web run dev     # http://localhost:4173
npm --prefix src/web test
npm --prefix src/web run build   # static files in src/web/dist
```

Offline use and the security policy are active in builds, not in the dev server.

## What we know, and what we do not

The example documents pass the veraPDF PDF/UA-1 check after saving and look identical to the originals, pixel for pixel.

- **Not yet tested by people who use screen readers.** Experience with NVDA, JAWS, VoiceOver, or others is what this project needs most.
- **Some files are still saved as images.** When text cannot be linked to tags, every page is turned into an image with readable text on top, which can blur when zoomed in. The app tells you when this happens. The notices we tested from Hancom HWP stay as real text. PDFs printed from Chrome do not yet.
- **OCR makes mistakes.** On our three example pages, turned into slightly tilted, noisy scans, about 99% of characters were right. Real scans will vary, and handwriting is not supported. Every scanned page is listed for a person to check.
- **OCR downloads about 33 MB the first time** and then works offline. It uses the CPU, and took 3 to 4 seconds per page on an Apple Silicon Mac. Older computers will be slower.
- **Edited text is not read by every app.** It uses the PDF standard `ActualText`, which macOS Preview ignores. Added lines and the new order do work there.
- **Added text supports** Latin, Greek, Cyrillic, Korean, Japanese, and Chinese. Arabic, Hebrew, Hindi, and Thai are not supported yet.
- **Passing a checker does not mean easy to read.** A person should check the order and the descriptions.

## Code

```
src/web/src/analyzer.js   finds lines, columns, tables, and headings
src/web/src/compiler.js   writes the tagged PDF
src/web/src/main.js       the editor
src/web/src/i18n.js       all interface text
src/engine/               Python tools: example documents and checks (see requirements.txt)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) to report a document that reads wrong, add a language, or send code.

## Support

[<img src="docs/buy-me-a-coffee.png" width="170" alt="Buy Me a Coffee">](https://buymeacoffee.com/dokkev)

Your support helps me keep working on Readable PDF. All features are free whether you donate or not. A GitHub star helps others find the project.

[Community guidelines](CODE_OF_CONDUCT.md) · [Report a security problem privately](SECURITY.md)

## Contact

[contact@dokkev.com](mailto:contact@dokkev.com). Please do not send documents that contain personal information.

## License

[AGPL-3.0-or-later](LICENSE). If you publish a modified version on the web, you must offer its source code to the people who use it. Third-party software is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
