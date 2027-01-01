import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import axe from 'axe-core';
import { chromium } from 'playwright';
import * as mupdf from 'mupdf';
import { preview } from 'vite';

let server, browser;
before(async () => {
  server = await preview({ preview: { host: '127.0.0.1', port: 4288 } });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.httpServer.close();
});

async function start(t) {
  const context = await browser.newContext({ locale: 'ko-KR' });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.addInitScript(axe.source);
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForSelector('#sample-list button');
  return page;
}

async function audit(page) {
  const issues = await page.evaluate(async () => {
    const results = await window.axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return results.violations.map(v => [v.id, v.nodes.slice(0, 3).map(n => [n.target, n.failureSummary])]);
  });
  assert.deepEqual(issues, []);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

async function tabTo(page, selector) {
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    if (await page.locator(selector + ':focus').count()) {
      assert.ok(await page.evaluate(() => {
        const node = document.activeElement;
        const rect = node.getBoundingClientRect();
        return getComputedStyle(node).outlineStyle !== 'none' && node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }), selector);
      return;
    }
  }
  assert.fail('Cannot tab to ' + selector);
}

test('키보드로 예시 열기, 순서 변경, 실행 취소, 영역 추가 및 PDF 다운로드', async t => {
  const page = await start(t);
  const press = key => page.keyboard.press(key);
  await audit(page);
  await tabTo(page, '#sample-list button');
  await press('Enter');
  await page.waitForSelector('#file-name:focus');
  await tabTo(page, '#region-btn');
  await press('Enter');
  await press('Escape');
  assert.ok(await page.locator('#region-btn:focus').count());
  await tabTo(page, '#tag-list .row');
  const first = page.locator('.row-text').first();
  const title = await first.innerText();
  await press('Enter');
  await press('ArrowDown');
  await press('ArrowDown');
  await press('Control+Enter');
  assert.equal(await page.locator('.row[aria-pressed=true]').count(), 2);
  await press('Control+Enter');
  await press('ArrowUp');
  await press('ArrowUp');
  await press('Alt+ArrowDown');
  assert.notEqual(await first.innerText(), title);
  await press('Control+z');
  assert.equal(await first.innerText(), title);
  assert.ok(await page.locator('.row:focus').count());
  await page.locator('#region-btn').press('Enter');
  await press('ArrowUp');
  assert.equal(await page.locator('#region-form').evaluate(form => form.checkValidity()), false);
  await press('ArrowDown');
  await tabTo(page, '#region-form [type=submit]');
  await press('Enter');
  await page.waitForSelector('textarea:focus');
  await page.keyboard.insertText('추가한 안내');
  await audit(page);
  const download = page.waitForEvent('download');
  await page.locator('#dl-btn').press('Enter');
  const bytes = await readFile(await (await download).path());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  await page.waitForSelector('#remove-draft');
  const confirm = page.waitForEvent('dialog').then(d => d.accept());
  await Promise.all([confirm, page.locator('#remove-draft').press('Enter')]);
  await page.waitForSelector('#dl-btn:focus');
  assert.match(await page.locator('#status').innerText(), /지웠습니다/);
});

test('다운로드 차단 시 편집 내용 복구, 보관본 삭제 취소와 확인', async t => {
  const page = await start(t);
  await page.locator('#sample-list button').first().press('Enter');
  await page.locator('.row').first().press('Enter');
  await page.locator('textarea').first().fill('복구 확인');
  await page.evaluate(() => { HTMLAnchorElement.prototype.click = function () { window.blocked = this.download; }; });
  await page.locator('#dl-btn').press('Enter');
  await page.waitForSelector('#remove-draft');
  assert.match(await page.evaluate(() => window.blocked), /_readable.pdf$/);
  assert.match(await page.locator('#status').innerText(), /다운로드를 요청/);
  await page.reload();
  await page.locator('#draft-resume').waitFor(); // press는 버튼이 나타나기를 기다리지 않는다
  await page.locator('#draft-resume').press('Enter');
  await page.getByRole('button', { name: /복구 확인/ }).first().waitFor();
  await page.reload();
  await page.waitForSelector('#draft-delete');
  const cancel = page.waitForEvent('dialog').then(d => d.dismiss());
  await Promise.all([cancel, page.locator('#draft-delete').press('Enter')]);
  assert.ok(await page.locator('#draft-resume').isVisible());
  const confirm = page.waitForEvent('dialog').then(d => d.accept());
  await Promise.all([confirm, page.locator('#draft-delete').press('Enter')]);
  await page.waitForSelector('#choose-btn:focus');
  assert.equal(await page.locator('#draft-resume').isVisible(), false);
});

test('320px에서 시작 화면과 편집기 접근성', async t => {
  const page = await start(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await audit(page);
  await page.locator('#sample-list button').first().press('Enter');
  await page.locator('.row').first().press('Enter');
  await audit(page);
});

test('다른 탭에서 편집 중인 문서를 덮어쓰지 않는다', async t => {
  const page = await start(t);
  const other = await page.context().newPage();
  await other.goto(page.url());
  for (const tab of [page, other]) {
    await tab.locator('#sample-list button').first().press('Enter');
    await tab.locator('.row').first().press('Enter');
  }
  await page.locator('textarea').first().fill('첫 번째 작업');
  await page.locator('#dl-btn').press('Enter');
  await page.waitForSelector('#remove-draft');
  await other.locator('textarea').first().fill('두 번째 작업');
  await other.waitForSelector('#file-error:not(:empty)');
  await page.reload();
  await page.locator('#draft-resume').waitFor(); // press는 버튼이 나타나기를 기다리지 않는다
  await page.locator('#draft-resume').press('Enter');
  await page.getByRole('button', { name: /첫 번째 작업/ }).first().waitFor();
});

test('키보드로 지정한 영역에 실제 OCR 실행', async t => {
  const page = await start(t);
  await page.locator('#sample-list button').first().press('Enter');
  await page.waitForSelector('#file-name:focus');
  await page.locator('#region-btn').press('Enter');
  await tabTo(page, '#region-form [type=submit]');
  await page.keyboard.press('Enter');
  await tabTo(page, '.acts [data-kind=ocr]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('textarea:focus')?.value.trim(), null, { timeout: 30000 });
});

test('그림 설명을 쓰는 동안은 고칠 곳에 남고, 다 써도 문서가 검증됐다고 말하지 않는다', async t => {
  const page = await start(t);
  const fixes = page.locator('.fix');
  const open = async () => {
    await page.locator('#sample-list button').first().click();
    await fixes.first().click();
    await page.waitForFunction(() => document.activeElement?.dataset.kind === 'alt');
  };
  await open();
  const before = await fixes.count();
  await page.keyboard.type('가');
  assert.equal(await fixes.count(), before);
  assert.ok(await page.locator('#panel-review').isHidden());

  // 쓰던 칸에서 곧바로 같은 항목을 눌러도 눌린다
  await fixes.first().click();
  await page.waitForFunction(() => document.activeElement?.dataset.kind === 'alt');

  await page.keyboard.press('Enter');
  await page.waitForFunction((n) => document.querySelectorAll('.fix').length === n - 1, before);
  if (before === 1) {
    assert.equal(await page.locator('#panel-title').textContent(), '자동으로 찾은 문제가 없습니다');
    assert.ok(await page.locator('#panel-review').isVisible());
  }
  await audit(page);

  // 지우면 다시 나타난다
  await page.locator('#undo-btn').click();
  await page.waitForFunction((n) => document.querySelectorAll('.fix').length === n, before);
});

test('읽을 글자가 없는 쪽이 있으면 저장하기 전에 묻는다', async t => {
  const page = await start(t);
  const doc = new mupdf.PDFDocument();
  doc.insertPage(-1, doc.addPage([0, 0, 300, 400], 0, doc.newDictionary(), '0.8 g 20 20 200 200 re f'));
  await page.locator('#file-input').setInputFiles({
    name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(doc.saveToBuffer('').asUint8Array()),
  });
  await page.waitForSelector('#file-name:focus');
  const asked = [];
  let answer = false;
  page.on('dialog', async (d) => {
    asked.push(d.message());
    await (answer ? d.accept() : d.dismiss());
  });
  let downloads = 0;
  page.on('download', () => downloads++);

  await page.locator('#dl-btn').click();
  await page.waitForFunction(() => document.querySelector('#dl-btn').getAttribute('aria-disabled') !== 'true');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /1쪽/);
  assert.equal(downloads, 0);

  answer = true;
  const saved = page.waitForEvent('download');
  await page.locator('#dl-btn').click();
  await saved;
  assert.equal(asked.length, 2);
});
