import { isHeadingRole, isTableNode, readText } from './analyzer.js';
import { t, uiLang } from './i18n.js';

export const escHtml = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function buildReport(fileName, analyses) {
  const all = analyses.flatMap((a, i) => a.cleanLogical.map((node) => ({ node, page: i + 1 })));
  const read = all.filter(({ node }) => node.role !== 'Artifact');
  const images = read.filter(({ node }) => node.role === 'Figure');
  const headings = read.filter(({ node }) => isHeadingRole(node.role));
  const rows = [
    ['info.pages', analyses.length],
    ['report.order', analyses.reduce((n, a) => n + a.interleaveJumps, 0)],
    ['report.headings', headings.length],
    ['report.tables', read.filter(({ node }) => isTableNode(node)).length],
    ['report.images', `${images.filter(({ node }) => node.alt?.trim()).length} / ${images.length}`],
    ['report.skipped', all.length - read.length],
  ];
  const date = new Intl.DateTimeFormat(uiLang, { dateStyle: 'long' }).format(new Date());
  const title = escHtml(t('report.title'));
  const cells = [[t('report.date'), date], ...rows.map(([key, v]) => (key === 'info.pages' ? [t(key, { n: v }), ''] : [t(key), v]))];
  return `<!DOCTYPE html>
<html lang="${uiLang}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>
:root{color-scheme:light dark}
body{font:400 17px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 24px}
h1{font-size:28px;line-height:1.3;margin:0 0 4px}h2{font-size:20px;margin:32px 0 8px}
table{width:100%;border-collapse:collapse;margin-top:20px}th,td{text-align:start;padding:10px 0;border-bottom:1px solid #8796b0}th{font-weight:400}td{font-weight:700}
ul{list-style:none;padding:0}.H2{margin-inline-start:24px}.H3{margin-inline-start:48px}
</style></head><body>
<h1>${title}</h1><p>${escHtml(fileName)}</p>
<table>${cells.map(([k, v]) => `<tr><th scope="row">${escHtml(k)}</th><td>${escHtml(v)}</td></tr>`).join('')}</table>
${headings.length ? `<h2>${escHtml(t('report.outline'))}</h2>
<ul>${headings.map(({ node, page }) => `<li class="${node.role}">${escHtml(readText(node))} (${escHtml(t('fix.page', { n: page }))})</li>`).join('')}</ul>` : ''}
</body></html>`;
}
