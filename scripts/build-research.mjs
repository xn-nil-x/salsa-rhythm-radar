// Build docs/research/onsets.html from docs/research/ONSETS.md (self-contained page).
//   npm run research
// A deliberately small Markdown subset: headings, paragraphs, lists (nested by 2
// spaces), tables, links, **bold**, *italic*, `code`.
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync('docs/research/ONSETS.md', 'utf8');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[(V|П|И)(\s[^\]]*)?\]/g, (_, k, rest) => `<span class="tag tag-${k === 'V' ? 'v' : k === 'П' ? 'p' : 'i'}">${k}${rest ?? ''}</span>`);
const slug = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

const lines = src.split('\n');
const out = [];
const toc = [];
let title = 'Исследование';
let i = 0;
while (i < lines.length) {
  const l = lines[i];
  if (/^# /.test(l)) {
    title = l.slice(2).trim();
    i++;
    continue;
  }
  const h = /^(#{2,3}) (.*)$/.exec(l);
  if (h) {
    const lvl = h[1].length;
    const id = slug(h[2]);
    if (lvl === 2) toc.push(`<li><a href="#${id}">${inline(h[2])}</a></li>`);
    out.push(`<h${lvl} id="${id}">${inline(h[2])}</h${lvl}>`);
    i++;
    continue;
  }
  if (/^\|/.test(l)) {
    const rows = [];
    while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
    const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const head = cells(rows[0]);
    const align = cells(rows[1]).map((c) => (c.endsWith(':') ? ' class="num"' : ''));
    const body = rows.slice(2).map((r) => '<tr>' + cells(r).map((c, k) => `<td${align[k] ?? ''}>${inline(c)}</td>`).join('') + '</tr>');
    out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c, k) => `<th${align[k] ?? ''}>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody></table></div>`);
    continue;
  }
  if (/^\s*(-|\d+\.) /.test(l)) {
    // Nested lists by indentation (2 spaces per level).
    const stack = [];
    let html = '';
    while (i < lines.length && (/^\s*(-|\d+\.) /.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && stack.length))) {
      const m = /^(\s*)(-|\d+\.) (.*)$/.exec(lines[i]);
      if (!m) {
        html += ' ' + inline(lines[i].trim());
        i++;
        continue;
      }
      const depth = Math.floor(m[1].length / 2);
      const tag = m[2] === '-' ? 'ul' : 'ol';
      while (stack.length > depth + 1) html += `</li></${stack.pop()}>`;
      if (stack.length === depth + 1) html += '</li>';
      while (stack.length < depth + 1) {
        stack.push(tag);
        html += `<${tag}>`;
      }
      html += `<li>${inline(m[3])}`;
      i++;
    }
    while (stack.length) html += `</li></${stack.pop()}>`;
    out.push(html);
    continue;
  }
  if (l.trim() === '') {
    i++;
    continue;
  }
  const para = [];
  while (i < lines.length && lines[i].trim() !== '' && !/^(#|\||\s*(-|\d+\.) )/.test(lines[i])) para.push(lines[i++].trim());
  out.push(`<p>${inline(para.join(' '))}</p>`);
}

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Атаки и трекер — Salsa Rhythm Radar</title>
<meta name="description" content="${esc(title)}">
<style>
:root { --bg:#f7f5f0; --card:#fff; --text:#1d2229; --muted:#5d6672; --line:#e2ddd2; --accent:#b4532a; --link:#1f5fae; --v:#2e7d4f; --p:#8a6d1d; --i:#6b4fa0; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#12161c; --card:#1a2028; --text:#e6e9ee; --muted:#9aa3ae; --line:#2b333d; --accent:#e08a5f; --link:#7fb0ff; --v:#6cc58f; --p:#d9b45a; --i:#b59cf0; } }
:root[data-theme="dark"] { --bg:#12161c; --card:#1a2028; --text:#e6e9ee; --muted:#9aa3ae; --line:#2b333d; --accent:#e08a5f; --link:#7fb0ff; --v:#6cc58f; --p:#d9b45a; --i:#b59cf0; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
main { max-width: 920px; margin: 0 auto; padding: 24px 16px 64px; }
header.hero { border-bottom: 2px solid var(--accent); margin-bottom: 24px; padding-bottom: 12px; }
header.hero h1 { font-size: clamp(24px, 5vw, 34px); line-height: 1.2; margin: 0 0 8px; }
header.hero .sub { color: var(--muted); }
nav.toc { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px 16px; margin-bottom: 24px; }
nav.toc ol { margin: 0; padding-left: 20px; columns: 2; column-gap: 24px; }
@media (max-width: 640px) { nav.toc ol { columns: 1; } }
h2 { margin-top: 40px; padding-top: 8px; border-top: 1px solid var(--line); font-size: 24px; }
h3 { margin-top: 28px; font-size: 19px; }
a { color: var(--link); text-decoration-thickness: 1px; text-underline-offset: 2px; }
code { background: var(--card); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; font-size: 0.9em; }
.table-wrap { overflow-x: auto; margin: 12px 0 20px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
th { background: color-mix(in srgb, var(--accent) 10%, var(--card)); }
td.num, th.num { text-align: right; white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
li { margin: 4px 0; }
.tag { display: inline-block; font-size: 11px; font-weight: 700; padding: 0 6px; border-radius: 999px; border: 1px solid currentColor; vertical-align: 1px; white-space: nowrap; }
.tag-v { color: var(--v); } .tag-p { color: var(--p); } .tag-i { color: var(--i); }
footer { margin-top: 48px; color: var(--muted); font-size: 14px; }
</style>
</head>
<body>
<main>
<header class="hero"><h1>${inline(title)}</h1><div class="sub">Salsa Rhythm Radar · <a href="./">приложение</a> · <a href="guide.html">руководство</a></div></header>
<nav class="toc"><b>Содержание</b><ol>${toc.join('')}</ol></nav>
${out.join('\n')}
<footer>Метки: <span class="tag tag-v">V</span> проверено по статье или её странице · <span class="tag tag-p">П</span> библиография проверена, детали по памяти · <span class="tag tag-i">И</span> наш вывод. Исходник: docs/research/ONSETS.md.</footer>
</main>
</body>
</html>
`;
writeFileSync('docs/research/onsets.html', html);
console.log(`docs/research/onsets.html: ${(html.length / 1024).toFixed(0)} KB`);
