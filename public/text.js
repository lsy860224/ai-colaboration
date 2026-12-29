/** AI가 쓴 Markdown을 DOM으로 바꾼다. HTML은 해석하지 않고 글자 그대로 보여 준다. */
const make = (tag, cls, ...kids) => { const el = document.createElement(tag); if (cls) el.className = cls; el.append(...kids); return el; };

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|(https:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?'"])/g;
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) out.push(make('code', '', m[1]));
    else if (m[2]) out.push(make('strong', '', ...inline(m[2])));
    else {
      const a = make('a', '', m[3] ?? m[5]);
      Object.assign(a, { href: m[4] ?? m[5], target: '_blank', rel: 'noopener noreferrer' });
      out.push(a);
    }
  }
  return [...out, text.slice(at)];
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const BLOCK = /^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s|\|.*\||-{3,}\s*$)/;

function listOf(lines) {
  const base = lines[0].match(ITEM);
  const list = make(/\d/.test(base[2]) ? 'ol' : 'ul');
  if (list.tagName === 'OL') list.start = parseInt(base[2], 10);
  for (let i = 0; i < lines.length;) {
    const m = lines[i++].match(ITEM);
    const inner = [];
    while (i < lines.length && !(ITEM.test(lines[i]) && lines[i].match(ITEM)[1].length <= base[1].length)) inner.push(lines[i++]);
    const text = m[3].replace(/^\[( |x)\]\s/i, (_, c) => (c === ' ' ? '☐ ' : '☑ '));
    const li = make('li', '', ...inline(text));
    const sub = inner.findIndex((l) => ITEM.test(l));
    const more = (sub < 0 ? inner : inner.slice(0, sub)).map((l) => l.trim()).filter(Boolean).join(' ');
    if (more) li.append(' ', ...inline(more));
    if (sub >= 0) li.append(listOf(inner.slice(sub)));
    list.append(li);
  }
  return list;
}

export function markdown(source) {
  const box = document.createDocumentFragment(), lines = source.replaceAll('\r', '').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      i++;
      box.append(make('pre', '', code.join('\n')));
    } else if (/^#{1,6}\s/.test(line)) {
      const [, marks, text] = line.match(/^(#+)\s+(.*)$/);
      box.append(make(`h${Math.min(marks.length + 2, 6)}`, '', ...inline(text)));
      i++;
    } else if (/^-{3,}\s*$/.test(line)) { box.append(make('hr')); i++; }
    else if (line.startsWith('>')) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) quote.push(lines[i].replace(/^>\s?/, ''));
      box.append(make('blockquote', '', markdown(quote.join('\n'))));
    } else if (/^\|.*\|/.test(line) && /^\|?[\s:|-]+\|?$/.test(lines[i + 1] ?? '')) {
      const head = make('tr', '', ...cells(line).map((c) => make('th', '', ...inline(c)))), body = make('tbody');
      for (i += 2; i < lines.length && /^\|.*\|/.test(lines[i]); i++) body.append(make('tr', '', ...cells(lines[i]).map((c) => make('td', '', ...inline(c)))));
      const scroll = make('div', 'scroll', make('table', '', make('thead', '', head), body));
      scroll.tabIndex = 0;
      box.append(scroll);
    } else if (ITEM.test(line)) {
      const list = [];
      for (; i < lines.length && (ITEM.test(lines[i]) || /^\s{2,}\S/.test(lines[i]) || (!lines[i].trim() && ITEM.test(lines[i + 1] ?? ''))); i++) if (lines[i].trim()) list.push(lines[i]);
      box.append(listOf(list));
    } else {
      const text = [line];
      for (i++; i < lines.length && lines[i].trim() && !BLOCK.test(lines[i]); i++) text.push(lines[i]);
      box.append(make('p', '', ...inline(text.join('\n'))));
    }
  }
  return box;
}

export function diffView(diff) {
  const pre = make('pre', 'diff');
  pre.tabIndex = 0;
  for (const line of diff.split('\n')) {
    const cls = /^(diff |index |--- |\+\+\+ )/.test(line) ? 'file' : line[0] === '+' ? 'add' : line[0] === '-' ? 'del' : line[0] === '@' ? 'at' : '';
    pre.append(make('span', cls, `${line}\n`));
  }
  return pre;
}
