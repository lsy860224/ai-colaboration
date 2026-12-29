/** 화면과 실행: claude.ai 아티팩트 안에서 돈다. 자료는 모두 Notion에 있고, 여기에는 Notion 주소만 저장한다. */
import { markdown } from '../public/text.js';
import {
  STATE, KINDS, OWNERS, RANKS, FORMATS, GROUPS, SURE, USES, STOPS, idOf, https, rowOf, propsOf, changed, pageOf, basesOf, databaseOf, directives,
  bodyOf, settle, toBody, escapeText, dayOf, showDay, showTime, showWhen, dueText, byNeed, byDay, asks, marked, markNow, stalled, myTurn, count, basicsText,
  herePrompt, readResult, codePrompt, codeUrl, startsWith, threadsLength, explain, didNotRun,
} from './core.js';

/* ========== 도우미 ========== */
const $ = (s) => document.querySelector(s);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (k in el && !k.startsWith('aria') && !['list', 'form'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false && x !== 0 && x !== ''));
  return el;
}
const btn = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);
const link = (label, href, cls = 'button', props = {}) => h('a', { href, class: cls, target: '_blank', rel: 'noopener noreferrer', ...props }, label);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
/** undo: 되돌리기 버튼이 할 일 */
function toast(text, undo) {
  const el = toastBox;
  (sheet.open ? sheet : document.body).append(el); // 서랍이 열려 있으면 그 안에 있어야 눌린다
  el.replaceChildren(h('span', {}, text), ...(undo ? [btn('되돌리기', () => { el.classList.remove('on'); undo(); }, 'plain')] : []));
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), undo ? 9000 : 4500);
}
async function copy(text, said = '복사했습니다') {
  try { await navigator.clipboard.writeText(text); toast(said); } catch {
    const box = h('textarea', { value: text, class: 'quiet' });
    (sheet.open ? sheet : document.body).append(box);
    box.select();
    toast(document.execCommand('copy') ? said : '복사하지 못했습니다. 글을 직접 골라 복사해 주세요');
    box.remove();
  }
}
/** 글 안의 https 주소는 링크로, 색 코드는 견본과 함께 보인다. */
function rich(text) {
  const out = [];
  let at = 0;
  for (const m of String(text).matchAll(/(https:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?])|(#[0-9a-f]{6})\b/gi)) {
    out.push(text.slice(at, m.index));
    at = m.index + m[0].length;
    out.push(m[1] ? link(m[1].length > 60 ? `${m[1].slice(0, 57)}…` : m[1], m[1], '') : h('span', { class: 'color' }, h('i', { style: { background: m[2] }, 'aria-hidden': 'true' }), m[2]));
  }
  return [...out, text.slice(at)];
}

/* ========== 상태 ========== */
const S = {
  hub: '', hubView: '', hubUrl: '', template: '', home: '', map: {}, projects: [], work: new Map(), posts: new Map(), basics: new Map(),
  at: 0, loading: false, ready: false, problem: null, errors: new Map(), busy: new Set(), touched: new Map(), guides: null,
};
/** 쓰던 글과 고른 것. 새로 열어도 남는다. */
const ui = { draft: {}, req: {}, fix: {}, kept: {}, edited: {}, project: '', find: '', sure: 'all', done: 8, making: '' };
const live = new Map();
const main = $('#main'), sheet = $('#sheet'), toastBox = $('#toast');
let open = null, view = '';

const memory = {
  get(key) { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장할 수 없으면 이번에만 쓴다 */ } },
};
const uiPart = () => ({ draft: ui.draft, req: ui.req, fix: ui.fix, kept: ui.kept, edited: ui.edited, project: ui.project });
let keepTimer;
const keepNow = () => { clearTimeout(keepTimer); memory.set('room2-ui', uiPart()); };
const keep = () => { clearTimeout(keepTimer); keepTimer = setTimeout(keepNow, 300); };
const keepRows = () => memory.set('room2-rows', { hub: S.hub, projects: S.projects, work: [...S.work.values()], posts: [...S.posts.values()], at: S.at });

/** 템플릿으로 만든 데이터베이스 이름의 앞부분. 프로젝트 이름으로 바꾼다. */
const OLD = '[프로젝트]';
const running = () => S.projects.filter((p) => p.status !== '종료');
const projectOf = (row) => S.projects.find((p) => p.id === row.project) ?? { id: row.project, title: '', repo: '' };
const usersOf = (post) => running().filter((p) => S.map[p.id]?.posts === post.box);
const nameOf = (kind, row) => (kind === 'post' ? usersOf(row).map((p) => p.title).join(', ') : projectOf(row).title);
const storeOf = (kind) => ({ work: S.work, post: S.posts })[kind];
const inProject = (kind, row) => !ui.project || (kind === 'post' ? S.map[ui.project]?.posts === row.box : row.project === ui.project);

/* ========== 연결 ========== */
const waiting = {};
const use = (name) => (waiting[name] ??= window.claude?.use ? Promise.resolve(window.claude.use(name)).catch(() => null) : Promise.resolve(null));

async function call(tool, input) {
  const mcp = await use('mcp');
  if (!mcp) throw { code: 'no_mcp' };
  return (await mcp.callTool('Notion', tool, input, { cache: false }))?.payload;
}
/** 읽기만 한 번 다시 해 본다. 쓰기는 두 번 들어갈 수 있어 다시 하지 않는다. */
async function read(tool, input) {
  try { return await call(tool, input); } catch (e) {
    if (!e?.retryable) throw e;
    await wait(e.retryAfterMs ?? 1200 + Math.random() * 800);
    return call(tool, input);
  }
}
const textAt = async (id) => { const p = await read('notion-fetch', { id }); return typeof p === 'string' ? p : String(p?.text ?? ''); };

/** 저장된 보기로 모두 읽는다. 원본을 바로 조회하는 길은 워크스페이스가 함께 쓰는 한도가 있어, 쓸 보기가 없을 때만 쓴다. */
async function rowsOf(kind, source, view) {
  const out = [];
  let cursor = '';
  do {
    const p = await read('notion-query-data-sources', { data: { ...(view ? { mode: 'view', view_url: view, page_size: 100 } : { mode: 'rows', data_source_url: source, limit: 100 }), ...(cursor ? { start_cursor: cursor } : {}) } });
    out.push(...(p?.results ?? []).map((r) => rowOf(kind, r)).filter((r) => r.id));
    cursor = p?.has_more && p.next_cursor ? p.next_cursor : '';
  } while (cursor && out.length < 1000);
  return out;
}

/* ---------- 앱이 기억하는 것: Notion 주소뿐 ---------- */
let db = null, base = '', saving = Promise.resolve();
function saveSettings() {
  const body = { v: 2, hub: S.hub, hubView: S.hubView, hubUrl: S.hubUrl, template: S.template, home: S.home, map: JSON.parse(JSON.stringify(S.map)) };
  memory.set('room2-set', body);
  if (db) saving = saving.then(() => db.doc(`${base}/settings`).set(body)).catch(() => {});
}
function takeSettings(got) {
  if (!got?.hub || got.v !== 2) return false;
  Object.assign(S, { hub: got.hub, hubView: got.hubView ?? '', hubUrl: got.hubUrl ?? '', template: got.template ?? '', home: got.home ?? '', map: JSON.parse(JSON.stringify(got.map ?? {})) });
  return true;
}

/** 프로젝트 페이지에서 그 프로젝트의 데이터베이스와 보기를 찾는다. 보기에 거르기가 생길 수 있어 하루에 한 번 다시 본다. */
async function mapOf(p) {
  let m = S.map[p.id];
  if (!m?.work || m.raw || m.day !== dayOf() || m.postsUrl !== p.posts) {
    const bases = basesOf(await textAt(p.url)), find = (word) => bases.find((b) => b.name.includes(word)), work = find('작업 요청함'), basics = find('기본사항');
    const look = async (url) => (url ? databaseOf(await textAt(url)) : {});
    const [w, b, c] = await Promise.all([look(work?.url), look(basics?.url), look(p.posts).catch((e) => ({ err: explain(e).msg }))]);
    m = { work: work?.source ?? '', workView: w.view ?? '', basics: basics?.source ?? '', basicsView: b.view ?? '', basicsUrl: basics?.url ?? '', posts: c.source ?? '', postsView: c.view ?? '', postsUrl: p.posts, raw: bases.some((x) => x.name.startsWith(OLD)), day: c.err ? '' : dayOf() };
    if (c.err) S.errors.set(`c-${p.id}`, `홍보 작업함을 읽지 못했습니다. ${c.err}`); else S.errors.delete(`c-${p.id}`);
  }
  if (JSON.stringify(m) !== JSON.stringify(S.map[p.id])) { S.map[p.id] = m; saveSettings(); }
  return m;
}

/** 이 뒤로 내가 바꾼 줄은 늦게 온 옛 값으로 덮지 않는다. */
function put(store, rows, extra, began, old) {
  for (const r of rows) {
    const was = old.get(r.id);
    const mine = was && (S.busy.has(r.id) || (S.touched.get(r.id) ?? 0) > began);
    store.set(r.id, mine ? was : Object.assign(was ?? {}, r, extra));
  }
}
let going = null;
const refresh = () => (going ??= pull().finally(() => { going = null; S.loading = false; draw(); }));
async function pull() {
  if (!S.hub) return;
  const began = Date.now(), jobs = new Map();
  S.loading = true;
  drawBar();
  const get = (kind, source, view) => {
    const key = view || source;
    if (!jobs.has(key)) { const job = rowsOf(kind, source, view); job.catch(() => {}); jobs.set(key, job); }
    return jobs.get(key);
  };
  const both = (m) => [m?.work ? get('work', m.work, m.workView) : [], m?.posts ? get('post', m.posts, m.postsView) : []];
  for (const p of running()) both(S.map[p.id]);
  try {
    const projects = await rowsOf('project', S.hub, S.hubView);
    S.projects = projects.sort((a, b) => STATE.indexOf(a.status === '준비' ? '진행중' : a.status) - STATE.indexOf(b.status === '준비' ? '진행중' : b.status) || a.title.localeCompare(b.title));
    S.problem = null;
  } catch (e) { S.problem = explain(e); return; }
  if (ui.project && !running().some((p) => p.id === ui.project)) ui.project = '';
  const work = new Map(), posts = new Map();
  await Promise.all(running().map(async (p) => {
    try {
      const m = await mapOf(p), [w, c] = await Promise.all(both(m));
      put(work, w, { project: p.id }, began, S.work);
      put(posts, c, { box: m.posts }, began, S.posts);
      if (m.work) S.errors.delete(p.id); else S.errors.set(p.id, "페이지 안에서 '작업 요청함'을 찾지 못했습니다. '새 프로젝트' 템플릿으로 만든 페이지인지 확인해 주세요.");
    } catch (e) {
      const why = explain(e);
      S.errors.set(p.id, why.msg);
      if (why.gone) { delete S.map[p.id]; saveSettings(); }
      for (const [id, r] of S.work) if (r.project === p.id) work.set(id, r);
      for (const [id, r] of S.posts) if (r.box === S.map[p.id]?.posts) posts.set(id, r);
    }
  }));
  for (const [store, next] of [[S.work, work], [S.posts, posts]]) for (const [id, r] of store) if ((S.touched.get(id) ?? 0) > began) next.set(id, r);
  S.work = work;
  S.posts = posts;
  S.at = began;
  S.ready = true;
  keepRows();
  await Promise.all([...S.basics.keys()].map((id) => loadBasics(id, true).catch(() => {})));
}
async function loadBasics(pid, again) {
  if (S.basics.has(pid) && !again) return S.basics.get(pid);
  const p = S.projects.find((x) => x.id === pid);
  if (!p) return [];
  const began = Date.now(), m = await mapOf(p), old = new Map((S.basics.get(pid) ?? []).map((r) => [r.id, r])), next = new Map();
  if (m.basics) put(next, await rowsOf('basic', m.basics, m.basicsView), { project: pid }, began, old);
  for (const [id, r] of old) if ((S.touched.get(id) ?? 0) > began) next.set(id, r);
  S.basics.set(pid, [...next.values()]);
  draw();
  return S.basics.get(pid);
}

/* ========== 바꾸기 ========== */
/** 화면에서 본 것과 지금이 같은지 볼 속성 */
const SEEN = { work: ['status', 'summary', 'link'], post: ['status', 'caption', 'link', 'date'], basic: ['status', 'text'], project: ['status'] };
const failed = (e, said = '') => {
  const { msg } = explain(e);
  toast(didNotRun(e) ? `${said}${msg}` : `${said}${msg} 바뀌었을 수도 있어 다시 읽습니다.`);
  if (!didNotRun(e)) { S.touched.clear(); refresh(); }
};
/**
 * 한 줄을 바꾼다. 먼저 지금 값을 다시 읽어, 내가 본 것과 다르면 바꾸지 않고 새 내용을 보인다.
 * 바뀌기 전의 값을 돌려주고, 바꾸지 않았으면 null을 돌려준다.
 */
async function change(kind, row, patch, { before, quiet } = {}) {
  if (S.busy.has(row.id)) return null;
  S.busy.add(row.id);
  draw(true);
  const was = Object.fromEntries(Object.keys(patch).map((k) => [k, row[k]]));
  try {
    const { values } = pageOf(await textAt(row.url));
    if (values) {
      const now = rowOf(kind, { ...values, url: row.url });
      if ([...new Set([...SEEN[kind], ...Object.keys(patch)])].some((k) => k in now && JSON.stringify(now[k]) !== JSON.stringify(row[k]))) {
        Object.assign(row, now);
        toast('그사이 내용이 바뀌어 있었습니다. 바꾸지 않고 새 내용을 불러왔으니 다시 봐 주세요.');
        return null;
      }
    }
    if (before) await before();
    await call('notion-update-page', { page_id: row.id, command: 'update_properties', properties: propsOf(kind, patch) });
    Object.assign(row, patch);
    S.touched.set(row.id, Date.now());
    keepRows();
    return was;
  } catch (e) {
    if (quiet) throw e;
    failed(e);
    return null;
  } finally { S.busy.delete(row.id); draw(true); }
}
async function decide(kind, row, patch, said, options) {
  const was = await change(kind, row, patch, options);
  if (!was) return false;
  delete ui.fix[row.id];
  keep();
  draw(true);
  toast(said, () => change(kind, row, was).then((ok) => ok && toast('되돌렸습니다')));
  return true;
}
const insert = (row, content, at = 'end') => call('notion-update-page', { page_id: row.id, command: 'insert_content', content, position: { type: at } });

const wrote = new Map(); // 본문에 이미 적은 고칠 점. 상태만 못 바꿨을 때 두 번 적지 않는다
async function sendFix(kind, row) {
  const text = (ui.fix[row.id] ?? '').trim();
  if (!text) return toast(asks(row) ? '답을 적어 주세요' : '고칠 점을 적어 주세요');
  if (kind === 'work') return decide('work', row, { status: '수정요청', fix: text }, asks(row) ? '답을 보냈습니다. 이어서 시작할 방법을 골라 주세요' : '고칠 점을 보냈습니다. 이어서 시작할 방법을 골라 주세요').then((ok) => ok && show({ type: 'work', id: row.id }));
  return decide('post', row, { status: '수정요청' }, '고칠 점을 본문에 적었습니다. 뮤즈가 다음 확인 때 다시 만듭니다', {
    before: async () => { if (wrote.get(row.id) !== text) await insert(row, `## 수정 요청 (${showWhen(Date.now())})\n${text.split('\n').map((l) => `- ${escapeText(l.replace(/^[-*]\s+/, ''))}`).join('\n')}`, 'start'); wrote.set(row.id, text); },
  });
}

/* ---------- 앱 안에서 Claude가 처리 ---------- */
async function runHere(row, web) {
  if (live.has(row.id) || S.busy.has(row.id)) return;
  const p = projectOf(row), was = { status: row.status, summary: row.summary }, ctl = new AbortController();
  live.set(row.id, { ctl, text: '' });
  draw(true);
  let claimed = false;
  try {
    const sample = await use('sample');
    if (!sample) throw { code: 'no_claude' };
    const [basics, before] = await Promise.all([loadBasics(p.id), was.status === '수정요청' ? textAt(row.url).then((t) => pageOf(t).body) : '']);
    if (!(await change('work', row, { status: '진행중', summary: markNow() }, { quiet: true }))) return;
    claimed = true;
    const search = web && Boolean((await sample.limits?.().catch(() => null))?.webSearch);
    const r = await sample(herePrompt(row, p, basicsText(basics), before), {
      cache: false, signal: ctl.signal, ...(search ? { webSearch: true } : {}),
      onText: ({ text }) => { const l = live.get(row.id), el = document.getElementById(`live-${row.id}`); if (l) l.text = text; if (el) el.replaceChildren(markdown(text)); },
    });
    if (!r?.text?.trim()) throw { code: 'empty_completion' };
    const got = readResult(r.text), from = (r.sources ?? []).filter((s) => https(s.url)).slice(0, 12);
    if (r.truncated) got.body += '\n\n(답이 길어 뒷부분이 잘렸습니다)';
    if (from.length) got.body += `\n\n### 찾아본 자료\n${from.map((s) => `- [${String(s.title || s.url).replace(/[[\]]/g, '')}](${s.url})`).join('\n')}`;
    ui.kept[row.id] = got;
    keepNow();
    await saveResult(row);
  } catch (e) {
    const stop = e?.code === 'cancelled' || ctl.signal.aborted;
    const { msg } = explain(e, claimed || ['no_claude', 'not_granted'].includes(e?.code) ? 'Claude' : 'Notion');
    if (claimed && !ui.kept[row.id]) await change('work', row, was, { quiet: true }).catch(() => {});
    toast(stop ? '멈췄습니다. 요청은 그대로 있습니다' : ui.kept[row.id] ? '결과는 나왔지만 Notion에 저장하지 못했습니다. 다시 저장을 눌러 주세요' : msg);
  } finally { live.delete(row.id); draw(true); }
}
/** 만든 결과를 잃지 않게, 저장될 때까지 이 기기에 둔다. */
async function saveResult(row) {
  const got = ui.kept[row.id];
  if (!got) return;
  const title = `## 결과 (${(got.when ??= showWhen(Date.now()))})`;
  if (got.body && !got.saved) {
    // 지난번 저장이 답 없이 끊겼으면 들어갔는지 먼저 본다
    if (!got.tried || !(await textAt(row.url)).includes(title)) { got.tried = true; keep(); await insert(row, `${title}\n${toBody(got.body)}`); }
    got.saved = true;
    keep();
  }
  if (!(await change('work', row, { status: '검수대기', summary: got.summary, link: row.link || (got.body ? row.url : ''), told: false }, { quiet: true }))) throw { code: 'input', message: '그사이 요청이 바뀌었습니다' };
  delete ui.kept[row.id];
  keep();
  if (open?.id === row.id) { open.body = undefined; loadBody(open); }
  toast('끝났습니다. 내 차례에서 확인해 주세요');
}
const retrySave = (row) => saveResult(row).catch((e) => failed(e, '저장하지 못했습니다. '));

/* ---------- 등록 ---------- */
async function register(d) {
  const p = running().find((x) => x.id === d.project), post = d.kind === 'SNS 게시물', m = p && S.map[p.id], source = post ? m?.posts : m?.work;
  const title = (d.title ?? '').trim(), what = (d.what ?? '').trim();
  if (!p) return toast('프로젝트를 골라 주세요');
  if (!title) return toast('무엇을 맡길지 한 줄로 적어 주세요');
  if (!source) return toast(post ? "이 프로젝트에는 '홍보 작업함'이 없습니다. 프로젝트 화면에서 정해 주세요" : '이 프로젝트의 작업 요청함을 찾지 못했습니다');
  const kind = post ? 'post' : 'work';
  const row = post ? { title, status: '기획중', format: d.format ?? '', date: d.due ?? '' } : { title, status: '요청', what: what || title, kind: d.kind ?? '', owner: d.owner ?? '', rank: d.rank ?? '', due: d.due ?? '', done: (d.done ?? '').trim() };
  const input = { parent: { type: 'data_source_id', data_source_id: source.replace('collection://', '') }, pages: [{ properties: propsOf(kind, Object.fromEntries(Object.entries(row).filter(([, v]) => v))), ...(post && what ? { content: escapeText(what) } : {}) }] };
  open.sending = true;
  paintSheet();
  try {
    const got = await call('notion-create-pages', input), url = https(got?.pages?.[0]?.url);
    ui.req = { project: d.project };
    keep();
    if (!url) { toast('등록했습니다'); sheet.close(); S.touched.clear(); return refresh(); }
    const full = { ...rowOf(kind, { url }), ...row, url, id: idOf(url), at: new Date().toISOString(), ...(post ? { box: source } : { project: p.id }) };
    storeOf(kind).set(full.id, full);
    S.touched.set(full.id, Date.now());
    keepRows();
    draw(true);
    toast('Notion에 등록했습니다');
    if (sheet.open) show({ type: kind, id: full.id, fresh: true });
  } catch (e) {
    if (open) open.sending = false;
    paintSheet();
    const { msg } = explain(e);
    toast(didNotRun(e) ? msg : `${msg} 등록됐을 수도 있으니 작업함을 먼저 확인해 주세요.`);
    if (!didNotRun(e)) refresh();
  }
}
async function addBasic(p, d) {
  const row = { title: (d.title ?? '').trim(), text: (d.text ?? '').trim(), group: d.group || '제품', status: d.status || '초안', uses: d.uses ?? [], source: (d.source ?? '').trim() };
  if (!row.title || !row.text) return toast('항목과 내용을 적어 주세요');
  open.sending = true;
  paintSheet();
  try {
    const got = await call('notion-create-pages', { parent: { type: 'data_source_id', data_source_id: S.map[p.id].basics.replace('collection://', '') }, pages: [{ properties: propsOf('basic', row) }] }), url = https(got?.pages?.[0]?.url);
    if (url) { const full = { ...rowOf('basic', { url }), ...row, project: p.id }; S.basics.get(p.id)?.push(full); S.touched.set(full.id, Date.now()); }
    edited(p.id, row.title);
    sheet.close();
    toast('기본사항에 더했습니다');
    draw(true);
  } catch (e) { if (open) open.sending = false; paintSheet(); failed(e); }
}
/** 저장소가 있는 프로젝트는 문서가 원본이라, 바꾼 항목을 모아 반영을 맡길 수 있게 한다. */
function edited(pid, title) {
  if (!S.projects.find((p) => p.id === pid)?.repo) return;
  ui.edited[pid] = [...new Set([...(ui.edited[pid] ?? []), title])];
  keep();
}

/* ---------- 새 프로젝트 ---------- */
async function rename(p) {
  const bases = basesOf(await textAt(p.url));
  for (const b of bases.filter((x) => x.name.startsWith(OLD))) await call('notion-update-data-source', { data_source_id: b.source, title: b.name.replace(OLD, p.title) });
  if (S.map[p.id]) S.map[p.id].raw = false;
  saveSettings();
}
async function createProject(d) {
  const p = { title: (d.title ?? '').trim(), intro: (d.intro ?? '').trim(), repo: (d.repo ?? '').trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), posts: d.posts ?? '', status: '진행중' };
  if (!p.title) return toast('프로젝트 이름을 적어 주세요');
  if (p.repo && !/^[\w.-]+\/[\w.-]+$/.test(p.repo)) return toast('저장소는 소유자/이름으로 적어 주세요');
  const step = (text) => { ui.making = text; paintSheet(); };
  try {
    step('Notion에 페이지를 만드는 중');
    await loadHome();
    if (!S.template) throw { code: 'input', message: "프로젝트 데이터베이스에 '새 프로젝트' 템플릿이 없습니다." };
    const got = await call('notion-create-pages', { parent: { type: 'data_source_id', data_source_id: S.hub.replace('collection://', '') }, pages: [{ properties: propsOf('project', Object.fromEntries(Object.entries(p).filter(([, v]) => v))), template_id: S.template }] });
    const url = https(got?.pages?.[0]?.url);
    if (!url) throw { code: 'input', message: '만든 페이지의 주소를 받지 못했습니다. 새로고침해서 확인해 주세요.' };
    step('작업 요청함과 기본사항이 생기기를 기다리는 중');
    let found = false;
    for (let i = 0; i < 20 && !found; i++) { await wait(window.__quick ?? 3000); const names = basesOf(await textAt(url)).map((b) => b.name); found = ['작업 요청함', '기본사항'].every((w) => names.some((n) => n.includes(w))); }
    const row = { ...p, id: idOf(url), url };
    if (found) { step('이름을 붙이는 중'); await rename(row); }
    ui.making = '';
    sheet.close();
    if (going) await going;
    await refresh();
    toast(found ? `'${p.title}' 프로젝트를 만들었습니다. 기본사항부터 채워 주세요` : 'Notion이 아직 데이터베이스를 만들고 있습니다. 1분 뒤 새로고침해 주세요');
    if (found) { ui.project = row.id; location.hash = '#basics'; }
  } catch (e) { ui.making = ''; paintSheet(); failed(e); }
}

/* ---------- 처음 연결과 지시문 ---------- */
async function connect(address) {
  const id = idOf(address);
  if (!id) return toast('Notion 데이터베이스 주소를 붙여 넣어 주세요');
  S.loading = true;
  draw(true);
  try {
    const text = await textAt(address.trim()), got = databaseOf(text);
    if (!got.source || !['프로젝트', '상태'].every((f) => got.fields.includes(f))) throw { code: 'input', message: "그 주소는 '프로젝트' 데이터베이스가 아닙니다. '프로젝트'와 '상태' 속성이 있는 데이터베이스여야 합니다." };
    Object.assign(S, { hub: got.source, hubView: got.view, hubUrl: address.trim(), template: got.template, home: got.parent, map: {}, projects: [], guides: null, ready: false, problem: null });
    S.work.clear(); S.posts.clear(); S.basics.clear();
    saveSettings();
    await refresh();
  } catch (e) { S.problem = explain(e); } finally { S.loading = false; draw(true); }
}
async function loadHome() {
  if (S.template && S.home) return;
  const got = databaseOf(await textAt(S.hubUrl || S.hub));
  if (got.template !== S.template || got.parent !== S.home) { S.template = got.template; S.home = got.parent; saveSettings(); }
}
async function loadGuides() {
  if (S.guides) return;
  S.guides = { state: 'wait' };
  try { await loadHome(); S.guides = { list: S.home ? directives(await textAt(S.home)) : [] }; } catch (e) { S.guides = { err: explain(e).msg }; }
  draw();
}

/* ========== 화면: 작은 조각 ========== */
const TINT = { 'Claude Code': 'var(--code)', Cowork: 'var(--claude)', Duet: 'var(--duet)', 뮤즈: 'var(--muse)', 나: 'var(--mine)' };
const who = (name) => name && h('span', { class: 'who', style: { '--c': TINT[name] ?? 'var(--edge)' } }, name);
const meta = (...parts) => { const list = parts.filter(Boolean); return h('p', { class: 'meta' }, list.flatMap((x, i) => (i ? [' · ', x] : [x]))); };
const due = (row) => { const d = dueText(row.due); return d && row.status !== '완료' ? h('span', { class: d.late ? 'late' : '' }, d.text) : null; };
const pill = (status) => h('span', { class: `pill${status === '검수대기' ? ' mine-tag' : ''}` }, status === '검수대기' ? '내 차례' : status);
const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
const group = (label, control, hint) => h('div', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
const input = (obj, key, props = {}) => h(props.rows ? 'textarea' : 'input', { id: `f-${props.name ?? key}`, value: obj[key] ?? '', autocomplete: 'off', oninput: (e) => { obj[key] = e.target.value; keep(); }, ...props });
/** 하나 고르기. 다시 누르면 고르지 않은 것이 된다. */
const chips = (label, obj, key, options, { must, after } = {}) => h('div', { class: 'chips', role: 'group', 'aria-label': label }, options.map((o) => btn(o, (e) => {
  obj[key] = obj[key] === o && !must ? '' : o;
  for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b.textContent === obj[key]));
  keep();
  after?.();
}, '', { 'aria-pressed': String(obj[key] === o) })));
const many = (label, obj, key, options) => h('div', { class: 'chips', role: 'group', 'aria-label': label }, options.map((o) => btn(o, (e) => {
  const has = (obj[key] ?? []).includes(o);
  obj[key] = options.filter((x) => (x === o ? !has : (obj[key] ?? []).includes(x)));
  e.currentTarget.setAttribute('aria-pressed', String(!has));
}, '', { 'aria-pressed': String((obj[key] ?? []).includes(o)) })));
const act = (row, label, run, cls = '') => btn(S.busy.has(row.id) ? '저장하는 중' : label, run, cls, { disabled: S.busy.has(row.id) });
const duetLink = (cls = 'button') => link('Duet에 알리기', 'https://claude.ai/duet', cls, { onclick: () => copy('작업함 확인해 줘', "'작업함 확인해 줘'를 복사했습니다. 열린 Duet에 붙여 넣으세요") });
const projectPick = (all = true) => running().length > 1 && h('select', { id: 'pick', 'aria-label': '프로젝트', onchange: (e) => { ui.project = e.target.value; keep(); draw(true); } },
  all && h('option', { value: '', selected: !ui.project }, '모든 프로젝트'), running().map((p) => h('option', { value: p.id, selected: ui.project === p.id }, p.title)));

/* ---------- 내 차례 ---------- */
function fixBox(row, label, hint) {
  return field(label, h('textarea', { id: `fix-${row.id}`, rows: 3, value: ui.fix[row.id] ?? '', placeholder: hint, oninput: (e) => { ui.fix[row.id] = e.target.value; keep(); } }));
}
const openFix = (row) => { ui.fix[row.id] ??= ''; draw(true); document.getElementById(`fix-${row.id}`)?.focus(); };
const closeFix = (row) => { delete ui.fix[row.id]; keep(); draw(true); };

function reviewActions(row) {
  const q = asks(row), fixing = q || row.id in ui.fix;
  return [
    fixing && fixBox(row, q ? '답' : '고칠 점', q ? '알아야 할 것을 적어 주세요' : '무엇을 어떻게 고칠지 적어 주세요'),
    h('div', { class: 'row' }, fixing
      ? [act(row, q ? '답하고 다시 맡기기' : '고칠 점 보내기', () => sendFix('work', row), 'mine'), !q && btn('취소', () => closeFix(row), 'plain'), q && act(row, '이대로 완료', () => finish(row), 'plain')]
      : [act(row, '승인', () => decide('work', row, { status: '승인' }, '승인했습니다. 남은 실행은 Duet이 확인받고 마칩니다'), 'mine'), btn('수정 요청', () => openFix(row)), act(row, '이대로 완료', () => finish(row), 'plain')]),
  ];
}
const finish = (row) => decide('work', row, { status: '완료', told: true }, '완료로 바꿨습니다');

function reviewCard(row) {
  const q = asks(row);
  return h('article', { class: 'ask' },
    h('header', {}, meta(nameOf('work', row), row.kind, who(row.owner), due(row)), h('h3', {}, btn(row.title, () => show({ type: 'work', id: row.id }), 'name'))),
    q && h('p', { class: 'lead' }, '답이 필요합니다'),
    row.summary ? h('p', { class: 'body' }, rich(row.summary.replace(/^질문\s*:\s*/, ''))) : h('p', { class: 'soft' }, '결과 요약이 비어 있습니다. 자세히를 눌러 본문을 확인해 주세요.'),
    h('div', { class: 'row' }, row.link && idOf(row.link) !== row.id && link('결과 열기', row.link), btn('자세히', () => show({ type: 'work', id: row.id }))),
    reviewActions(row));
}
function stuckCard(row) {
  return h('article', { class: 'ask' }, h('header', {}, meta(nameOf('work', row), row.kind), h('h3', {}, row.title)),
    h('p', { class: 'body' }, ui.kept[row.id] ? '결과는 나왔지만 Notion에 저장되지 않았습니다.' : '앱에서 Claude가 처리하다가 멈췄습니다. 창을 닫았거나 연결이 끊겼을 수 있습니다.'),
    h('div', { class: 'row' }, ui.kept[row.id] ? act(row, '다시 저장', () => retrySave(row), 'mine') : act(row, '다시 시작', () => runHere(row, row.kind === '조사·검토'), 'mine'),
      act(row, '요청으로 되돌리기', () => { delete ui.kept[row.id]; decide('work', row, { status: '요청', summary: '' }, '요청으로 되돌렸습니다'); }, 'plain')));
}
const captionBox = (row) => (row.caption ? h('div', { class: 'post' }, h('p', { class: 'body' }, rich(row.caption)), h('div', { class: 'row' }, btn('글 복사', () => copy(row.caption), 'plain'), row.format === 'Threads' && h('small', { class: threadsLength(row.caption) > 500 ? 'warn' : '' }, `${threadsLength(row.caption)} / 500자`))) : null);
function checkActions(row) {
  const fixing = row.id in ui.fix;
  return [
    fixing && fixBox(row, '고칠 점', '뮤즈가 읽고 다시 만듭니다'),
    h('div', { class: 'row' }, fixing ? [act(row, '고칠 점 보내기', () => sendFix('post', row), 'mine'), btn('취소', () => closeFix(row), 'plain')]
      : [act(row, '승인', () => decide('post', row, { status: '승인' }, row.date ? `승인했습니다. ${showDay(row.date)}에 게시할 차례가 됩니다` : '승인했습니다. 게시일이 비어 있으니 정해 주세요'), 'mine'), btn('수정 요청', () => openFix(row))]),
  ];
}
function checkCard(row) {
  return h('article', { class: 'ask' },
    h('header', {}, meta(nameOf('post', row), row.format, row.date ? `${showDay(row.date)} 게시 예정` : '게시일 없음'), h('h3', {}, btn(row.title, () => show({ type: 'post', id: row.id }), 'name'))),
    captionBox(row) ?? h('p', { class: 'warn' }, '캡션이 비어 있습니다.'),
    h('div', { class: 'row' }, row.link ? link('결과물 열기', row.link) : h('span', { class: 'soft' }, '결과물 링크가 없습니다'), btn('자세히', () => show({ type: 'post', id: row.id }))),
    checkActions(row));
}
function publishActions(row) {
  const threads = row.format === 'Threads', d = (ui.draft[`url-${row.id}`] ??= { url: '' });
  return [
    h('div', { class: 'row' }, threads && row.caption && threadsLength(row.caption) <= 500 ? link('Threads에서 올리기', `https://www.threads.com/intent/post?text=${encodeURIComponent(row.caption)}`, 'button mine')
      : row.caption && btn('글 복사', () => copy(row.caption), 'mine'), !threads && link('Instagram 열기', 'https://www.instagram.com/'), row.link && link('결과물 열기', row.link)),
    h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); const url = https(d.url); if (!url) return toast('올린 게시물의 주소를 붙여 넣어 주세요'); decide('post', row, { status: '게시완료', posted: url }, '게시완료로 적었습니다').then((ok) => { if (ok) { delete ui.draft[`url-${row.id}`]; keep(); } }); } },
      input(d, 'url', { name: `url-${row.id}`, type: 'url', placeholder: '올린 게시물 주소', 'aria-label': '올린 게시물 주소' }), h('button', { type: 'submit', disabled: S.busy.has(row.id) }, '게시했음')),
  ];
}
const publishCard = (row) => h('article', { class: 'ask' },
  h('header', {}, meta(nameOf('post', row), row.format, h('span', { class: 'late' }, row.date === dayOf() ? '오늘 게시' : `${showDay(row.date)} 게시 예정이었음`)), h('h3', {}, btn(row.title, () => show({ type: 'post', id: row.id }), 'name'))),
  captionBox(row) ?? h('p', { class: 'warn' }, '캡션이 비어 있습니다.'), publishActions(row));

/** 프로젝트마다 줄 두 개. 모든 줄이 '내 차례' 역을 지난다. */
function lines() {
  const list = running();
  return list.length > 0 && h('section', { class: 'map' }, h('h2', {}, '지금 어디까지 왔나'),
    h('div', { class: 'stops head', 'aria-hidden': 'true' }, h('span'), STOPS.map((s) => h('span', { class: s.mine ? 'me' : '' }, s.name))),
    list.map((p) => {
      const err = S.errors.get(p.id) ?? S.errors.get(`c-${p.id}`), m = S.map[p.id] ?? {}, line = (kind, name, rows) => h('div', { class: `stops ${kind}` }, h('span', { class: 'kind' }, name),
        count(rows, kind).map((n, i) => btn(n || h('span', { class: 'quiet' }, '0'), () => { ui.project = list.length > 1 ? p.id : ''; ui.jump = i; location.hash = kind === 'work' ? '#work' : '#posts'; draw(true); }, `stop${n ? ' has' : ''}${STOPS[i].mine ? ' me' : ''}`, { 'aria-label': `${p.title} ${name} ${STOPS[i].name} ${n}건` })));
      return h('div', { class: 'line' }, h('h3', {}, p.title, p.status !== '진행중' && h('small', {}, ` ${p.status}`)), err && h('p', { class: 'warn' }, err),
        line('work', '작업', [...S.work.values()].filter((r) => r.project === p.id)), m.posts && line('post', '콘텐츠', [...S.posts.values()].filter((r) => r.box === m.posts)));
    }));
}
function viewMine() {
  const t = myTurn([...S.work.values()].filter((r) => !live.has(r.id)), [...S.posts.values()]), n = turns(t);
  const cards = [...t.stuck.map(stuckCard), ...t.publish.map(publishCard), ...t.review.map(reviewCard), ...t.check.map(checkCard)];
  return h('div', { class: 'desk' },
    h('section', {}, h('h1', {}, n ? `${n}건이 내 확인을 기다립니다` : '지금 확인할 일이 없습니다'),
      t.review.some((r) => !asks(r)) && h('p', { class: 'soft' }, "승인하면 남은 배포나 발송을 Duet이 확인받고 마칩니다. 남은 일이 없으면 '이대로 완료'를 누르세요."),
      n ? h('div', { class: 'cards' }, cards) : h('p', { class: 'soft' }, '일을 맡기면 결과가 여기로 옵니다.'),
      !n && h('div', { class: 'row' }, btn('일 맡기기', () => newRequest(), 'primary'))),
    h('div', { class: 'side' }, t.mine.length > 0 && h('section', {}, h('h2', {}, '내가 할 일'), h('ul', { class: 'rows' }, t.mine.map((r) => h('li', { class: 'split' }, btn([h('b', {}, r.title), meta(nameOf('work', r), r.kind, due(r))], () => show({ type: 'work', id: r.id }), 'item'), act(r, '끝냈음', () => finish(r)))))),
      lines()));
}
const turns = (t) => t.review.length + t.stuck.length + t.check.length + t.publish.length;

/* ---------- 작업함 ---------- */
const fits = (r) => !ui.find.trim() || [r.title, r.what, r.summary, r.kind, r.owner].join(' ').toLowerCase().includes(ui.find.trim().toLowerCase());
const item = (r) => h('li', {}, btn([h('b', {}, r.title), meta(!ui.project && running().length > 1 && nameOf('work', r), r.kind, who(r.owner), r.rank === '높음' && r.status !== '완료' && h('span', { class: 'late' }, '급함'), due(r)),
  live.has(r.id) ? h('span', { class: 'wait' }, 'Claude가 쓰는 중') : asks(r) && r.status === '검수대기' ? h('span', { class: 'lead' }, '답이 필요합니다') : r.status === '수정요청' && h('span', { class: 'soft' }, '고칠 점을 전달함')], () => show({ type: 'work', id: r.id }), 'item'));
function board() {
  const rows = [...S.work.values()].filter((r) => inProject('work', r) && fits(r));
  return h('div', { class: 'board', id: 'board' }, STOPS.map((s, i) => {
    const mine = rows.filter((r) => s.work.includes(r.status)).sort(i === 4 ? (a, b) => String(b.at).localeCompare(String(a.at)) : byNeed), cut = i === 4 ? mine.slice(0, ui.done) : mine;
    return h('section', { class: `col${mine.length ? '' : ' none'}${s.mine ? ' me' : ''}`, id: `stop-${i}` }, h('h2', {}, s.name, h('small', {}, ` ${mine.length}`)),
      mine.length ? h('ul', { class: 'rows' }, cut.map(item)) : h('p', { class: 'soft' }, '없음'), mine.length > cut.length && btn(`${mine.length - cut.length}건 더 보기`, () => { ui.done += 20; draw(true); }, 'plain'));
  }));
}
function viewWork() {
  return [h('section', { class: 'bar' }, h('h1', {}, '작업함'), h('div', { class: 'row' },
    h('input', { id: 'find', type: 'search', value: ui.find, placeholder: '요청 찾기', 'aria-label': '요청 찾기', oninput: (e) => { ui.find = e.target.value; $('#board').replaceWith(board()); } }), projectPick())), S.work.size ? board() : empty('아직 맡긴 일이 없습니다.')];
}
const empty = (text) => h('section', { class: 'empty' }, h('p', {}, text), btn('일 맡기기', () => newRequest(), 'primary'));

/* ---------- 콘텐츠 ---------- */
function postItem(r) {
  const old = r.date && r.date < dayOf() && r.status !== '게시완료';
  return h('li', {}, btn([h('span', { class: `day${old ? ' late' : ''}` }, r.date ? showDay(r.date) : '날짜 없음'), h('span', {}, h('b', {}, r.title), meta(running().length > 1 && !ui.project && nameOf('post', r), r.format, old && h('span', { class: 'late' }, '게시일 지남'))), pill(r.status)], () => show({ type: 'post', id: r.id }), 'item dated'));
}
function viewPosts() {
  const rows = [...S.posts.values()].filter((r) => inProject('post', r)), now = rows.filter((r) => r.status !== '게시완료').sort(byDay), past = rows.filter((r) => r.status === '게시완료').sort((a, b) => byDay(b, a));
  const first = ui.jump !== undefined && STOPS[ui.jump].post;
  if (first) { now.sort((a, b) => first.includes(b.status) - first.includes(a.status) || byDay(a, b)); }
  return [h('section', { class: 'bar' }, h('h1', {}, '콘텐츠'), h('div', { class: 'row' }, projectPick(), btn('게시물 기획 올리기', () => newRequest({ kind: 'SNS 게시물' })))),
    now.length ? h('ul', { class: 'rows wide' }, now.map(postItem)) : empty(rows.length ? '남은 게시물이 없습니다.' : "'홍보 작업함'을 정한 프로젝트의 게시물이 여기에 모입니다."),
    past.length > 0 && h('details', { open: ui.jump === 4 }, h('summary', {}, `게시한 것 ${past.length}`), h('ul', { class: 'rows wide' }, past.map(postItem)))];
}

/* ---------- 기본사항 ---------- */
function viewBasics() {
  const p = running().find((x) => x.id === ui.project) ?? running()[0];
  if (!p) return empty('진행 중인 프로젝트가 없습니다.');
  const rows = S.basics.get(p.id);
  if (!rows) { loadBasics(p.id).catch((e) => { S.basics.set(p.id, []); S.errors.set(`b-${p.id}`, explain(e).msg); draw(); }); }
  const list = rows ?? [], open = list.filter((r) => r.status !== '확정'), shown = ui.sure === 'open' ? open : USES.includes(ui.sure) ? list.filter((r) => r.uses.includes(ui.sure)) : list, changedList = ui.edited[p.id] ?? [], err = S.errors.get(`b-${p.id}`);
  const tab = (key, label) => btn(label, () => { ui.sure = key; draw(true); }, '', { 'aria-pressed': String(ui.sure === key) });
  return [
    h('section', { class: 'bar' }, h('h1', {}, running().length > 1 ? '기본사항' : `${p.title} 기본사항`), h('div', { class: 'row' }, running().length > 1 && h('select', { id: 'pick', 'aria-label': '프로젝트', onchange: (e) => { ui.project = e.target.value; keep(); draw(true); } }, running().map((x) => h('option', { value: x.id, selected: x.id === p.id }, x.title))),
      btn('항목 더하기', () => show({ type: 'basic', project: p.id, form: { status: '초안', uses: [...USES], group: '제품' } })))),
    err && h('p', { class: 'warn' }, err),
    changedList.length > 0 && h('aside', { class: 'tip' }, h('p', {}, `${changedList.length === 1 ? `'${changedList[0]}'을` : `'${changedList[0]}' 등 ${changedList.length}개를`} 바꿨습니다. 저장소 문서가 원본이면 거기에도 반영을 맡겨 주세요.`), h('div', { class: 'row' },
      btn('반영 맡기기', () => newRequest({ project: p.id, kind: '개발', title: '기본사항을 저장소 문서에 반영', what: `Notion 기본사항에서 바꾼 항목을 저장소 문서에 반영하기: ${changedList.join(', ')}`, after: 'edited' })), btn('넘어가기', () => { delete ui.edited[p.id]; keep(); draw(true); }, 'plain'))),
    !rows ? h('p', { class: 'soft wait' }, '읽는 중') : h('section', { class: 'stack narrow' },
      h('div', { class: 'row between' }, h('div', { class: 'chips', role: 'group', 'aria-label': '볼 항목' }, tab('all', `전체 ${list.length}`), tab('open', `확인할 것 ${open.length}`), USES.map((u) => tab(u, u))),
        btn(USES.includes(ui.sure) ? `${ui.sure}용으로 복사` : '모두 복사', () => copy(`# ${p.title} 기본사항\n\n${basicsText(list, USES.includes(ui.sure) ? ui.sure : '')}`, '복사했습니다. 다른 AI에게 붙여 넣을 수 있습니다'), 'plain')),
      GROUPS.concat('그 밖').map((g) => {
        const mine = shown.filter((r) => (g === '그 밖' ? !GROUPS.includes(r.group) : r.group === g));
        return mine.length > 0 && h('section', { class: 'facts' }, h('h2', {}, g), h('ul', {}, mine.map((r) => h('li', {}, h('div', { class: 'fact' }, h('h3', {}, r.title, r.status !== '확정' && h('span', { class: 'pill draft' }, r.status || '미정')),
          r.text ? h('p', { class: 'body' }, rich(r.text)) : h('p', { class: 'soft' }, r.hint || '아직 적지 않았습니다'), h('small', {}, [r.uses.join(', '), r.source && `출처: ${r.source}`].filter(Boolean).join(' · '))),
          h('div', { class: 'row' }, r.status !== '확정' && r.text && act(r, '확정', () => decide('basic', r, { status: '확정' }, `'${r.title}'을 확정했습니다`).then((ok) => ok && (edited(p.id, r.title), draw(true)))), btn('고치기', () => show({ type: 'basic', id: r.id, project: p.id, form: { title: r.title, text: r.text, group: r.group, status: r.status, uses: [...r.uses], source: r.source } }), 'plain'))))));
      }), !shown.length && h('p', { class: 'soft' }, ui.sure === 'open' ? '모두 확정했습니다.' : '항목이 없습니다.')),
  ];
}

/* ---------- 프로젝트 ---------- */
function viewProjects() {
  loadGuides();
  const g = S.guides ?? {}, ended = S.projects.filter((p) => p.status === '종료');
  const row = (p) => h('li', { class: 'split' }, h('div', {}, h('h3', {}, p.title, h('span', { class: 'pill' }, p.status)), p.intro && h('p', { class: 'soft' }, p.intro), p.repo && h('small', {}, p.repo), S.errors.get(p.id) && h('p', { class: 'warn' }, S.errors.get(p.id))),
    h('div', { class: 'row' }, S.map[p.id]?.raw && act(p, '데이터베이스 이름 정리', () => { S.busy.add(p.id); draw(true); rename(p).then(() => toast('이름을 정리했습니다'), failed).finally(() => { S.busy.delete(p.id); draw(true); }); }), btn('고치기', () => show({ type: 'project', id: p.id, form: { title: p.title, intro: p.intro, repo: p.repo, posts: p.posts, status: p.status } })), link('Notion', p.url, 'button plain')));
  return [
    h('section', { class: 'bar' }, h('h1', {}, '프로젝트'), h('div', { class: 'row' }, btn('새 프로젝트', () => show({ type: 'project', form: (ui.draft.newProject ??= {}) })))),
    h('ul', { class: 'rows wide plainrows' }, S.projects.filter((p) => p.status !== '종료').map(row)),
    ended.length > 0 && h('details', {}, h('summary', {}, `끝난 프로젝트 ${ended.length}`), h('ul', { class: 'rows wide plainrows' }, ended.map(row))),
    h('section', { class: 'stack' }, h('h2', {}, '자동으로 돌게 하기'), h('p', { class: 'soft' }, '지시문을 뮤즈와 Duet에 한 번씩 넣으면 정한 시각에 작업함을 확인합니다. 원본은 Notion에 있습니다.'),
      g.err ? h('p', { class: 'warn' }, g.err) : g.list ? (g.list.length ? h('ul', { class: 'rows wide plainrows' }, g.list.map((d) => h('li', { class: 'split' }, h('details', {}, h('summary', {}, d.title), h('pre', {}, d.body)), btn('복사', () => copy(d.body, '지시문을 복사했습니다'))))) : h('p', { class: 'soft' }, "프로젝트 데이터베이스가 있는 페이지에서 '지시문'을 찾지 못했습니다.")) : h('p', { class: 'soft wait' }, '읽는 중'),
      h('div', { class: 'row' }, duetLink(), S.home && link('Notion 허브 열기', S.home, 'button plain'))),
    h('section', { class: 'stack' }, h('h2', {}, '앱으로 쓰기'), h('div', { class: 'row', id: 'install' }, installRow()), h('details', {}, h('summary', {}, '다른 Notion 데이터베이스에 연결'), setup())),
  ];
}
let installState = '';
function installRow() {
  if (installState === 'available') return btn('이 컴퓨터에 앱으로 설치', async () => { const d = await use('desktop'); installState = (await d.install.request().catch(() => '')) === 'installed' ? 'installed' : installState; draw(true); }, 'primary');
  if (installState === 'installed') return h('p', { class: 'soft' }, '이 컴퓨터에 앱으로 설치되어 있습니다.');
  if (installState === 'inside') return h('p', { class: 'soft' }, '설치한 앱에서 보고 있습니다.');
  return h('p', { class: 'soft' }, '맥북과 윈도우: Claude 데스크톱 앱에서 이 화면을 열면 여기에 설치 버튼이 나옵니다. 폰: Claude 앱에서 이 화면을 열어 씁니다.');
}
const setup = () => { const d = (ui.draft.hub ??= { url: '' }); return h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); connect(d.url); } }, field("'프로젝트' 데이터베이스 주소", input(d, 'url', { name: 'hub', type: 'url', placeholder: 'https://app.notion.com/p/…' }), 'Notion에서 데이터베이스를 열고 링크를 복사해 붙여 넣으세요.'), h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', disabled: S.loading }, S.loading ? '확인하는 중' : '연결'))); };

/* ========== 시트 ========== */
function show(spec) {
  open = spec;
  paintSheet();
  if (!sheet.open) sheet.showModal();
  sheet.append(toastBox);
  sheet.scrollTop = 0;
  if (['work', 'post'].includes(spec.type)) loadBody(spec);
}
const newRequest = (preset = {}) => {
  const one = running().length === 1 ? running()[0].id : '';
  if (!ui.req.title && !ui.req.what) ui.req = { project: ui.req.project };
  const d = Object.assign(ui.req, preset);
  d.project = running().some((p) => p.id === d.project) ? d.project : ui.project || one;
  keep();
  show({ type: 'new' });
};
async function loadBody(spec) {
  const row = storeOf(spec.type).get(spec.id);
  if (!row || spec.body !== undefined) return;
  spec.body = null;
  try { spec.body = bodyOf(pageOf(await textAt(row.url)).body); } catch (e) { spec.body = ''; spec.bodyErr = explain(e).msg; }
  if (open === spec) paintSheet();
}
function bodyBox() {
  if (open.body === null || open.body === undefined) return h('p', { class: 'soft wait' }, '본문을 읽는 중');
  if (open.bodyErr) return h('p', { class: 'warn' }, open.bodyErr);
  if (!open.body) return null;
  const box = h('div', { class: 'doc' }, markdown(open.body)), walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (/[\uE100-\uE17F]/.test(walk.currentNode.data)) walk.currentNode.data = settle(walk.currentNode.data);
  return h('section', {}, h('h3', {}, '본문'), box);
}
const facts = (...pairs) => h('dl', { class: 'facts2' }, pairs.filter(([, v]) => v && v.length !== 0).map(([k, v]) => [h('dt', {}, k), h('dd', { class: 'body' }, typeof v === 'string' ? rich(v) : v)]));

function startBlock(row) {
  const p = projectOf(row), how = row.owner === '나' ? 'me' : startsWith(row), url = codeUrl(codePrompt(row, p, S.map[p.id]?.basicsUrl), p.repo);
  open.web ??= row.kind !== '문서';
  const here = () => [act(row, '지금 Claude로 처리', () => runHere(row, open?.web), 'primary')];
  const code = (cls) => link('Claude Code로 열기', url, cls, { onclick: () => decide('work', row, { status: '진행중', owner: 'Claude Code' }, '진행중으로 바꿨습니다. 열린 화면에서 보내기를 눌러야 시작합니다') });
  const say = {
    me: '내가 하기로 한 일입니다.', here: '이 화면에서 Claude가 바로 조사하고 써서 Notion에 남깁니다. 창을 닫지 말아 주세요.',
    code: p.repo ? `지시가 채워진 Claude Code 화면이 ${p.repo} 저장소로 열립니다. 보내기를 누르면 시작합니다.` : '지시가 채워진 Claude Code 화면이 열립니다. 이 프로젝트에는 저장소가 정해져 있지 않으니 열린 화면에서 골라 주세요.',
    duet: 'Duet이 다음에 작업함을 확인할 때 시작합니다. 지금 시작하려면 Duet에 알려 주세요.', any: '글로 끝나는 일은 여기서 바로, 저장소를 고치는 일은 Claude Code로 시작합니다. 그대로 두면 Duet이 다음 확인 때 나눠 맡깁니다.',
  };
  return h('section', { class: 'guide' }, h('h3', {}, open.fresh ? '등록했습니다. 어떻게 시작할까요?' : row.status === '수정요청' ? '다시 시작하기' : '시작하기'), h('p', {}, say[how]),
    h('div', { class: 'row' }, how === 'me' ? act(row, '끝냈음', () => finish(row), 'primary') : how === 'here' ? here() : how === 'code' ? code('button primary') : how === 'any' ? [here(), code('button')] : null, how !== 'me' && duetLink(how === 'duet' ? 'button primary' : 'button plain')),
    ['here', 'any'].includes(how) && h('label', { class: 'opt' }, h('input', { type: 'checkbox', id: 'web', checked: open.web, onchange: (e) => { open.web = e.target.checked; } }), '웹에서 최신 자료도 찾기'));
}
function workState(row) {
  if (live.has(row.id)) return h('section', { class: 'guide' }, h('h3', { class: 'wait' }, 'Claude가 쓰는 중'), h('div', { class: 'doc', id: `live-${row.id}` }, markdown(live.get(row.id).text)), h('div', { class: 'row' }, btn('멈추기', () => live.get(row.id)?.ctl.abort())));
  if (ui.kept[row.id]) return h('section', { class: 'guide' }, h('h3', {}, '저장하지 못한 결과'), h('p', { class: 'body' }, ui.kept[row.id].summary), h('div', { class: 'row' }, act(row, '다시 저장', () => retrySave(row), 'mine'), btn('결과 복사', () => copy(`${ui.kept[row.id].summary}\n\n${ui.kept[row.id].body}`)), btn('버리기', () => { delete ui.kept[row.id]; keep(); draw(true); }, 'plain')));
  if (['요청', '수정요청'].includes(row.status)) return startBlock(row);
  if (row.status === '진행중') return h('section', { class: 'guide' }, h('p', {}, stalled(row) ? '앱에서 처리하다가 멈춘 일입니다.' : marked(row) ? '다른 화면에서 Claude가 처리하는 중일 수 있습니다.' : '진행 중입니다. 결과가 나오면 내 차례로 옵니다.'), h('div', { class: 'row' }, stalled(row) && act(row, '다시 시작', () => runHere(row, row.kind === '조사·검토'), 'mine'), act(row, '요청으로 되돌리기', () => decide('work', row, { status: '요청', ...(marked(row) ? { summary: '' } : {}) }, '요청으로 되돌렸습니다'), 'plain')));
  if (row.status === '검수대기') return h('section', { class: 'guide' }, row.summary && h('p', { class: 'body' }, rich(row.summary)), row.link && idOf(row.link) !== row.id && h('div', { class: 'row' }, link('결과 열기', row.link)), reviewActions(row));
  if (row.status === '승인') return h('section', { class: 'guide' }, h('p', {}, '승인했습니다. 남은 배포나 발송은 Duet이 확인받고 마칩니다.'), h('div', { class: 'row' }, act(row, '완료로 바꾸기', () => finish(row)), duetLink('button plain')));
  return h('section', { class: 'guide' }, h('p', {}, '끝난 일입니다.'), h('div', { class: 'row' }, act(row, '다시 열기', () => decide('work', row, { status: '요청' }, '요청으로 되돌렸습니다'), 'plain')));
}
function postState(row) {
  const go = (label, status, said, cls = 'plain') => act(row, label, () => decide('post', row, { status }, said), cls);
  if (row.status === '기획중') return h('section', { class: 'guide' }, h('p', {}, '기획을 다 봤으면 제작을 맡기세요. 뮤즈가 다음 확인 때 글과 사진, 영상을 만듭니다.'), h('div', { class: 'row' }, go('제작 맡기기', '제작대기', '제작대기로 바꿨습니다. 뮤즈가 다음 확인 때 만듭니다', 'primary')));
  if (['제작대기', '수정요청'].includes(row.status)) return h('section', { class: 'guide' }, h('p', {}, '뮤즈가 만들 차례입니다. 다 되면 내 차례로 옵니다.'), h('div', { class: 'row' }, go('기획중으로 되돌리기', '기획중', '기획중으로 되돌렸습니다')));
  if (row.status === '검수대기') return h('section', { class: 'guide' }, captionBox(row), row.link && h('div', { class: 'row' }, link('결과물 열기', row.link)), checkActions(row));
  if (row.status === '승인') return h('section', { class: 'guide' }, h('p', {}, row.date ? `${showDay(row.date)}에 게시합니다. 뮤즈가 그날 확인받고 올리거나, 직접 올리고 주소를 적어 주세요.` : '게시일이 비어 있습니다. 고치기에서 정해 주세요.'), captionBox(row), publishActions(row));
  return h('section', { class: 'guide' }, h('p', {}, '게시했습니다.'), h('div', { class: 'row' }, row.posted && link('게시물 보기', row.posted)));
}
function editForm(kind, row) {
  const f = open.edit, set = (label, key, props) => field(label, input(f, key, props));
  const parts = kind === 'work'
    ? [set('요청', 'title'), set('요청 내용', 'what', { rows: 4 }), set('완료 기준', 'done', { rows: 2 }), group('종류', chips('종류', f, 'kind', KINDS)), group('담당', chips('담당', f, 'owner', OWNERS)), group('우선순위', chips('우선순위', f, 'rank', RANKS)), set('마감', 'due', { type: 'date' })]
    : [set('제목', 'title'), set('캡션', 'caption', { rows: 6 }), group('형식', chips('형식', f, 'format', FORMATS)), set('게시일', 'date', { type: 'date' }), set('결과물 링크', 'link', { type: 'url' })];
  return h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); const patch = changed(row, f); if (patch.title === '') return toast('제목을 적어 주세요'); if (patch.link && !https(patch.link)) return toast('링크는 https://로 시작해야 합니다'); if (!Object.keys(patch).length) { open.edit = null; return paintSheet(); } decide(kind, row, patch, '고쳤습니다').then((ok) => { if (ok && open) { open.edit = null; paintSheet(); } }); } },
    parts, h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', disabled: S.busy.has(row.id) }, S.busy.has(row.id) ? '저장하는 중' : '저장'), btn('취소', () => { open.edit = null; paintSheet(); }, 'plain')));
}
const pickEdit = (kind, row) => Object.fromEntries((kind === 'work' ? ['title', 'what', 'done', 'kind', 'owner', 'rank', 'due'] : ['title', 'caption', 'format', 'date', 'link']).map((k) => [k, row[k] ?? '']));

const SHEETS = {
  work() {
    const row = S.work.get(open.id);
    if (!row) return ['요청', h('p', { class: 'soft' }, '이 요청은 더 이상 목록에 없습니다.')];
    const extra = ['검수대기'].includes(row.status);
    return [row.title, meta(nameOf('work', row), pill(row.status), row.kind, who(row.owner), row.rank && `우선순위 ${row.rank}`, due(row)), workState(row),
      open.edit ? editForm('work', row) : [facts(['요청 내용', row.what], ['완료 기준', row.done], ['고칠 점', row.fix], ['결과 요약', !extra && !marked(row) && row.summary], ['결과 링크', !extra && row.link && idOf(row.link) !== row.id && row.link], ['요청한 날', row.at && showDay(dayOf(new Date(row.at)))]),
        h('div', { class: 'row' }, btn('고치기', () => { open.edit = pickEdit('work', row); paintSheet(); }), link('Notion에서 열기', row.url, 'button plain')), !live.has(row.id) && bodyBox()]];
  },
  post() {
    const row = S.posts.get(open.id);
    if (!row) return ['게시물', h('p', { class: 'soft' }, '이 게시물은 더 이상 목록에 없습니다.')];
    const own = ['검수대기', '승인'].includes(row.status);
    return [row.title, meta(nameOf('post', row), pill(row.status), row.format, row.date && showDay(row.date), row.real && '실제 화면만 사용'), postState(row),
      open.edit ? editForm('post', row) : [facts(['캡션', !own && row.caption], ['결과물', !own && row.link], ['게시물', row.posted], ['출처', row.source], ['성과', ['reach', 'saves', 'shares', 'signups'].map((k, i) => row[k] !== '' && row[k] !== undefined && `${['도달', '저장', '공유', '신청'][i]} ${row[k]}`).filter(Boolean).join(' · ')]),
        h('div', { class: 'row' }, btn('고치기', () => { open.edit = pickEdit('post', row); paintSheet(); }), link('Notion에서 열기', row.url, 'button plain')), bodyBox()]];
  },
  new() {
    const d = ui.req, post = d.kind === 'SNS 게시물', p = running().find((x) => x.id === d.project), again = () => paintSheet();
    return [post ? '게시물 기획 올리기' : '일 맡기기', h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); const mark = d.after === 'edited' && d.project; register(d).then(() => { if (mark && !ui.req.title) { delete ui.edited[mark]; keep(); draw(); } }); } },
      running().length > 1 && group('프로젝트', h('div', { class: 'chips', role: 'group', 'aria-label': '프로젝트' }, running().map((x) => btn(x.title, () => { d.project = x.id; keep(); paintSheet(); }, '', { 'aria-pressed': String(d.project === x.id) })))),
      field(post ? '제목' : '무엇을 맡길까요?', input(d, 'title', { placeholder: post ? '예: 첫 주 이용 후기 캐러셀' : '예: 비슷한 서비스 다섯 곳의 가격 비교', maxLength: 200 })),
      group('종류', chips('종류', d, 'kind', [...KINDS, 'SNS 게시물'], { after: again }), !d.kind && '고르지 않으면 Duet이 정합니다.'),
      post && p && !S.map[p.id]?.posts && h('p', { class: 'warn' }, "이 프로젝트에는 '홍보 작업함'이 없습니다. 프로젝트 화면에서 먼저 정해 주세요."),
      field(post ? '기획 내용' : '자세한 내용', input(d, 'what', { rows: 5, placeholder: post ? '훅, 핵심 메시지, 행동 유도 문구, 장면' : '배경, 범위, 참고할 링크. 비워도 됩니다' })),
      post ? [group('형식', chips('형식', d, 'format', FORMATS)), field('게시일', input(d, 'due', { type: 'date' }))]
        : h('details', { open: Boolean(d.done || d.due || d.rank || d.owner) }, h('summary', {}, '완료 기준, 마감, 담당'), h('div', { class: 'stack' }, field('완료 기준', input(d, 'done', { rows: 2, placeholder: '무엇이 되면 끝난 것인지' })), field('마감', input(d, 'due', { type: 'date' })), group('우선순위', chips('우선순위', d, 'rank', RANKS)), group('담당', chips('담당', d, 'owner', OWNERS)))),
      h('p', { class: 'soft' }, '비밀번호나 고객 정보는 적지 마세요. 적은 글은 Notion에 저장되고 AI가 읽습니다.'),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', disabled: open.sending }, open.sending ? '등록하는 중' : '등록'), (d.title || d.what) && btn('지우기', () => { ui.req = { project: d.project }; keep(); paintSheet(); }, 'plain')))];
  },
  basic() {
    const p = S.projects.find((x) => x.id === open.project), row = open.id && S.basics.get(p.id)?.find((r) => r.id === open.id), f = open.form, busy = open.sending || (row && S.busy.has(row.id));
    return [row ? row.title : '항목 더하기', h('form', { class: 'stack', onsubmit: (e) => {
      e.preventDefault();
      if (!row) return addBasic(p, f);
      const patch = changed(row, f);
      if (!Object.keys(patch).length) return sheet.close();
      if (patch.title === '') return toast('항목 이름을 적어 주세요');
      decide('basic', row, patch, '고쳤습니다').then((ok) => { if (ok) { edited(p.id, row.title); sheet.close(); draw(true); } });
    } }, field('항목', input(f, 'title', { name: 'b-title' })), field('내용', input(f, 'text', { name: 'b-text', rows: 8 }), row?.hint), group('상태', chips('상태', f, 'status', SURE, { must: true }), '초안과 미정은 AI가 확정된 것처럼 쓰지 않습니다.'),
      group('쓰는 곳', many('쓰는 곳', f, 'uses', USES)), group('분류', chips('분류', f, 'group', GROUPS, { must: true })), field('출처', input(f, 'source', { name: 'b-source' })),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', disabled: busy }, busy ? '저장하는 중' : '저장'), row && link(row.images ? '참고 이미지 보기' : 'Notion에서 이미지 넣기', row.url, 'button plain')))];
  },
  project() {
    const row = open.id && S.projects.find((p) => p.id === open.id), f = open.form, shared = [...new Map(S.projects.filter((p) => p.posts && p.id !== open.id).map((p) => [p.posts, p.title]))], busy = ui.making || (row && S.busy.has(row.id));
    return [row ? row.title : '새 프로젝트', h('form', { class: 'stack', onsubmit: (e) => {
      e.preventDefault();
      if (f.posts && !https(f.posts)) return toast('홍보 작업함은 https://로 시작하는 주소여야 합니다');
      if (!row) return createProject(f).then(() => { if (!sheet.open) { delete ui.draft.newProject; keep(); } });
      const patch = changed(row, f);
      if (patch.title === '') return toast('이름을 적어 주세요');
      if (!Object.keys(patch).length) return sheet.close();
      decide('project', row, patch, '고쳤습니다').then((ok) => { if (ok) { sheet.close(); refresh(); } });
    } }, field('이름', input(f, 'title', { name: 'p-title' })), field('한 줄 소개', input(f, 'intro', { name: 'p-intro', rows: 2, placeholder: '누가 무엇을 하려고 쓰는지' })), field('GitHub 저장소', input(f, 'repo', { name: 'p-repo', placeholder: '소유자/이름' }), '개발을 맡길 때 이 저장소만 씁니다. 없으면 비워 두세요.'),
      field('홍보 작업함', input(f, 'posts', { name: 'p-posts', type: 'url', placeholder: 'Notion 데이터베이스 주소' }), 'SNS 게시물을 올릴 데이터베이스입니다.'), shared.length > 0 && h('div', { class: 'row' }, shared.map(([url, title]) => btn(`'${title}'과 같이 쓰기`, () => { f.posts = url; keep(); paintSheet(); }, 'plain'))),
      row && group('상태', chips('상태', f, 'status', STATE, { must: true }), "'진행중'인 프로젝트만 Duet과 뮤즈가 확인합니다."),
      !row && h('p', { class: 'soft' }, "'새 프로젝트' 템플릿으로 작업 요청함과 기본사항이 함께 생깁니다. 1분쯤 걸립니다."),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary', disabled: busy }, ui.making ? h('span', { class: 'wait' }, ui.making) : busy ? '저장하는 중' : row ? '저장' : '만들기')))];
  },
};
function paintSheet() {
  if (!open) return;
  const at = sheet.scrollTop, focus = document.activeElement?.id, [title, ...body] = SHEETS[open.type]();
  $('#sheet-in').replaceChildren(h('header', {}, h('h2', { id: 'sheet-title', tabIndex: -1 }, title), btn('닫기', () => sheet.close())), ...body.flat(3).filter(Boolean));
  sheet.scrollTop = at;
  if (focus && focus !== 'main') document.getElementById(focus)?.focus({ preventScroll: true });
}
sheet.addEventListener('close', () => { open = null; document.body.append(toastBox); draw(true); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

/* ========== 그리기 ========== */
const VIEWS = { mine: viewMine, work: viewWork, posts: viewPosts, basics: viewBasics, projects: viewProjects };
const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && !['checkbox'].includes(document.activeElement.type);
let late;
/** 글을 쓰는 중에는 다시 그리지 않고, 다 쓰면 그린다. now: 내가 누른 것이라 바로 그린다. */
function draw(now) {
  drawBar();
  clearTimeout(late);
  if (!now && typing()) { late = setTimeout(draw, 1500); return; }
  paint();
  if (open) paintSheet();
}
function drawBar() {
  const n = turns(myTurn([...S.work.values()].filter((r) => !live.has(r.id)), [...S.posts.values()])), c = $('#count'), again = $('#again');
  c.textContent = n;
  c.hidden = !n;
  again.hidden = !S.hub;
  again.disabled = S.loading;
  $('#when').textContent = S.loading ? '읽는 중' : S.at ? `${showTime(S.at)} 기준` : '새로고침';
  $('#new').hidden = !running().length;
  badge(n);
  const p = $('#notice'), text = S.problem && (S.hub || S.problem.connect) ? S.problem.msg : '';
  if (p.dataset.text !== text) { p.dataset.text = text; p.replaceChildren(text, ...(S.problem?.connect ? [' ', link('커넥터 열기', 'https://claude.ai/customize/connectors', '')] : [])); p.hidden = !text; }
}
function paint() {
  const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'mine', moved = name !== view, focus = document.activeElement?.closest?.('#main') ? document.activeElement.id : '';
  view = name;
  for (const a of $('#tabs').children) { const on = a.getAttribute('href') === `#${name}`; if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  if (!S.hub) main.replaceChildren(h('section', { class: 'first' }, h('h1', {}, 'Notion 작업함을 연결해 주세요'), h('p', { class: 'soft' }, S.booting ? '저장된 연결을 찾는 중입니다.' : '프로젝트마다 작업 요청함과 기본사항이 있는 Notion을 읽어 한 화면에 모읍니다.'), !S.booting && setup(), S.problem && h('p', { class: 'warn' }, S.problem.msg)));
  else if (!S.ready && !S.projects.length) main.replaceChildren(S.problem ? h('section', {}, h('h1', {}, 'Notion을 읽지 못했습니다'), h('p', {}, S.problem.msg), h('div', { class: 'row' }, btn('다시 읽기', () => refresh(), 'primary'))) : h('p', { class: 'soft wait' }, 'Notion을 읽는 중'));
  else main.replaceChildren(...[VIEWS[name]()].flat().filter(Boolean));
  if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  if (moved) scrollTo(0, 0);
  if (ui.jump !== undefined) { const el = name === 'work' && document.getElementById(`stop-${ui.jump}`); delete ui.jump; el?.scrollIntoView({ block: 'start' }); }
}

/* ---------- 설치한 데스크톱 앱 ---------- */
let badged = -1;
async function badge(n) {
  if (installState !== 'inside' || badged === n) return;
  badged = n;
  (await use('desktop'))?.app.dock.setBadge(n ? String(n) : '').catch(() => {});
}
async function desktop() {
  const d = await use('desktop');
  if (!d) return;
  if (d.app?.dock) {
    installState = 'inside';
    const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), g = c.getContext('2d');
    g.fillStyle = '#14161a'; g.beginPath(); g.roundRect(0, 0, 256, 256, 56); g.fill();
    g.lineWidth = 18; g.lineCap = 'round';
    for (const [color, y] of [['#f0834f', 72], ['#6ea6ff', 128], ['#4cc7b5', 184]]) { g.strokeStyle = color; g.beginPath(); g.moveTo(44, y); g.bezierCurveTo(120, y, 110, 128, 176, 128); g.stroke(); }
    g.fillStyle = '#ffb400'; g.beginPath(); g.arc(186, 128, 34, 0, 7); g.fill();
    d.app.dock.setIcon(c.toDataURL('image/png')).catch(() => {});
    drawBar();
  } else installState = await d.install?.state().catch(() => '') ?? '';
  if (view === 'projects') draw();
}

/* ========== 시작 ========== */
async function boot() {
  const said = memory.get('room2-set');
  S.booting = true;
  if (takeSettings(said)) {
    const old = memory.get('room2-rows');
    if (old?.hub === S.hub) { S.projects = old.projects ?? []; for (const r of old.work ?? []) S.work.set(r.id, r); for (const r of old.posts ?? []) S.posts.set(r.id, r); S.at = old.at; S.ready = S.projects.length > 0; }
    refresh();
  }
  draw(true);
  desktop();
  const [d, user] = await Promise.all([use('db'), use('user')]), id = await user?.id?.().catch(() => null);
  if (d && id) {
    base = `data/users/${id}`;
    db = d;
    const doc = await Promise.race([d.doc(`${base}/settings`).get().catch(() => null), wait(10000)]);
    if (doc?.exists && doc.data()?.hub !== S.hub && takeSettings(doc.data())) { memory.set('room2-set', doc.data()); S.ready = false; if (going) await going; refresh(); }
  } else if (!S.hub && !(await use('mcp'))) S.problem = explain({ code: 'no_mcp' });
  S.booting = false;
  draw(true);
}
function begin(kept) {
  Object.assign(ui, memory.get('room2-ui') ?? {}, kept?.ui ?? {});
  $('#new').addEventListener('click', () => newRequest());
  $('#again').addEventListener('click', () => { S.guides = null; refresh(); });
  addEventListener('hashchange', () => { draw(true); main.focus({ preventScroll: true }); });
  const stale = (ms) => S.hub && !document.hidden && Date.now() - S.at > ms && !going;
  document.addEventListener('visibilitychange', () => { if (stale(45000)) refresh(); });
  setInterval(() => { if (stale(120000)) refresh(); }, 15000);
  addEventListener('pagehide', keepNow);
  addEventListener('beforeunload', (e) => { if (live.size) e.preventDefault(); });
  boot();
}
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ ui: { ...uiPart(), sure: ui.sure, find: ui.find } }));
if (hot?.ready) hot.ready(begin); else begin(hot?.data);
