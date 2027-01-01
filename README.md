# Readable PDF

**Make any PDF readable with a screen reader.** Drop a file, fix what needs fixing, save. The page looks exactly the same; what changes is how it is read aloud: order, headings, tables, and image descriptions.

[한국어 안내](README.ko.md)

- **Runs 100% in your browser.** There is no server. Builds ship with a security policy (CSP) that blocks sending anything to other servers.
- **Works offline.** Open it once and it keeps working without a connection. You can install it as an app (PWA).
- **Keeps your edits.** Unfinished work is stored in your browser, and removed when you save the PDF or after 7 days.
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

Everything can be done from the keyboard.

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
- **Complex pages may be saved as images.** When text cannot be linked to tags, pages are turned into images with readable text on top. They can blur when zoomed in. The app tells you when this happens.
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

A star helps others find this. If you would like to chip in, [buy me a coffee](https://buymeacoffee.com/dokkev), and I’ll keep making more things that do some good in the world.

## Contact

[contact@dokkev.com](mailto:contact@dokkev.com). Please do not send documents that contain personal information.

## License

[AGPL-3.0-or-later](LICENSE). If you publish a modified version on the web, you must offer its source code to the people who use it. Third-party software is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
