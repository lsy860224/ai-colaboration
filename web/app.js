/** 화면과 실행: claude.ai 아티팩트 안에서 돈다. 서버도 API 키도 없다. */
import { markdown } from '../public/text.js';
import {
  roster, TZ, local, nowText, shortDate, KIND, READS, CHANNELS, system, quote, history, planPrompt, readPlan, levels, taskPrompt, reviewPrompt,
  sumPrompt, crossPrompt, visible, readReply, threadsLength, htmlOf, textOf, linkOf, imageOf, explain, didNotRun,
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
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}
const btn = (label, onclick, cls = '', props = {}) => h('button', { type: 'button', class: cls, onclick, ...props }, label);
const link = (label, href, cls = 'button', props = {}) => h('a', { href, class: cls, target: '_blank', rel: 'noopener noreferrer', ...props }, label);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clone = (x) => JSON.parse(JSON.stringify(x));

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4000);
}
async function copy(text, said = '복사했습니다') {
  try { await navigator.clipboard.writeText(text); toast(said); } catch {
    const box = h('textarea', { value: text, class: 'quiet' });
    document.body.append(box);
    box.select();
    toast(document.execCommand('copy') ? said : '복사하지 못했습니다. 글을 직접 골라 복사해 주세요');
    box.remove();
  }
}
/** 두 번 눌러야 하는 버튼. 이 화면에서는 확인 창을 띄울 수 없다. */
function twice(label, ask, run, cls = 'plain') {
  const b = btn(label, () => {
    if (b.dataset.sure) return run();
    b.dataset.sure = '1';
    b.textContent = ask;
    setTimeout(() => { delete b.dataset.sure; b.textContent = label; }, 4000);
  }, cls);
  return b;
}

/* ========== 연결 ========== */
const waiting = {};
const use = (name) => (waiting[name] ??= window.claude?.use ? Promise.resolve(window.claude.use(name)).catch(() => null) : Promise.resolve(null));

async function call(server, tool, input, options) {
  const mcp = await use('mcp');
  try {
    if (!mcp) throw { code: 'no_mcp' };
    return await mcp.callTool(server, tool, input, options);
  } catch (e) { throw { code: e?.code, message: e?.message, retryable: e?.retryable, retryAfterMs: e?.retryAfterMs, server }; }
}
/** 읽기만 한 번 다시 해 본다. 돈이 들거나 밖으로 나가는 일은 다시 하지 않는다. */
async function readOnly(server, tool, input) {
  try { return (await call(server, tool, input)).payload; } catch (e) {
    if (!e.retryable) throw e;
    await new Promise((r) => setTimeout(r, e.retryAfterMs ?? 1200 + Math.random() * 800));
    return (await call(server, tool, input)).payload;
  }
}

const GATE = 'Vercel';
let teams;
async function team() {
  if (data.settings.team?.id) return data.settings.team.id;
  teams ??= readOnly(GATE, 'list_teams', {}).then((p) => (p?.result?.teams ?? p?.teams ?? []).map(({ id, name, slug }) => ({ id, name, slug })));
  let list;
  try { list = await teams; } catch (e) { teams = undefined; throw e; }
  if (!list.length) throw { code: 'input', server: GATE, message: 'Vercel 팀을 찾지 못했습니다' };
  data.settings.team = list[0];
  saveSettings();
  return list[0].id;
}

/** 역할이 나뉜 대화를 보내기 좋게, 같은 쪽이 이어 말한 것은 합친다. */
const joined = (turns) => turns.reduce((out, t) => {
  const last = out.at(-1);
  if (last?.role === t.role) last.content += `\n\n${t.content}`; else out.push({ ...t });
  return out;
}, []);

async function ask(ai, turns, { signal, onText, search, claudeInstead } = {}) {
  const sys = system(ai);
  if (ai.via === 'claude' || claudeInstead) {
    const sample = await use('sample');
    if (!sample) throw { code: 'no_claude' };
    const web = search && Boolean((await sample.limits().catch(() => null))?.webSearch);
    const r = await sample([{ role: 'user', content: sys }, ...turns], { cache: false, signal, onText, ...(web ? { webSearch: true } : {}) });
    linked('claude', true);
    return { text: r.text, cut: r.truncated, by: 'Claude', sources: (r.sources ?? []).filter((s) => /^https?:\/\//.test(s.url)).slice(0, 10).map(({ url, title }) => ({ url, title })) };
  }
  try {
    const input = { teamId: await team(), model: ai.model, system: sys, messages: joined(turns), maxOutputTokens: 8000 };
    const r = await call(GATE, 'generate_ai_gateway_text', input, { signal, cache: false });
    const { text, cut } = textOf(r);
    if (!text.trim()) throw { code: 'input', server: GATE, message: `${ai.name}이(가) 빈 답을 보냈습니다` };
    linked(ai.id, true);
    return { text, cut, by: ai.model, sources: [] };
  } catch (e) {
    if (e.code !== 'cancelled') linked(ai.id, false, explain(e, e.server));
    throw e;
  }
}

/** 마지막으로 확인한 연결 상태. 바뀔 때만 저장한다. */
function linked(id, ok, why = {}) {
  const links = (data.settings.links ??= {}), was = links[id];
  if (was && was.ok === ok && was.fix === (why.fix ?? '')) return;
  links[id] = { ok, at: Date.now(), fix: why.fix ?? '', msg: why.msg ?? '' };
  saveSettings();
  draw();
}

/** 붙이기를 고른 때만 읽는 내 자료 */
async function mine(kind) {
  if (kind === 'calendar') {
    const p = await readOnly('Google Calendar', 'list_events', { startTime: local(new Date()), endTime: local(new Date(Date.now() + 14 * 864e5)), timeZone: TZ, orderBy: 'startTime', pageSize: 60 });
    const at = (x) => String(x?.dateTime ?? x?.date ?? '').slice(0, 16).replace('T', ' ');
    const rows = (p?.events ?? p?.items ?? []).map((e) => `- ${at(e.start)} ~ ${at(e.end)} ${e.summary ?? '(제목 없음)'}`);
    return quote('사용자의 앞으로 2주 일정', rows.join('\n') || '등록된 일정이 없다');
  }
  const p = await readOnly('Gmail', 'search_threads', { query: 'in:inbox newer_than:7d', pageSize: 15 });
  const rows = (p?.threads ?? []).map((t) => t.messages?.at(-1) ?? t).map((m) => `- ${String(m.date ?? '').slice(0, 16)} | ${m.sender ?? ''} | ${m.subject ?? '(제목 없음)'} | ${String(m.snippet ?? '').slice(0, 160)}`);
  return quote('최근 7일 받은 메일 목록', rows.join('\n') || '받은 메일이 없다');
}

/* ========== 저장 ========== */
const data = { settings: {}, turns: new Map(), projects: new Map(), tasks: new Map() };
const rev = new Map(), writing = new Map(), live = new Map(), watched = new Set();
let base = '', db = null, loaded = false;

const path = (name, id) => (name === 'settings' ? `${base}/settings` : `${base}/lists/${name}/${id}`);
function store(where, value) {
  if (!db) return Promise.resolve();
  const body = clone(value), now = writing.get(where);
  if (now) { now.next = body; return now.done; }
  const job = { next: body };
  job.done = (async () => {
    while (job.next) {
      const x = job.next;
      job.next = null;
      try { await db.doc(where).set(x); } catch (e) {
        if (e?.code !== 'unavailable') throw e;
        await new Promise((r) => setTimeout(r, 800 + Math.random() * 600));
        if (!job.next) await db.doc(where).set(x);
      }
    }
  })().finally(() => writing.delete(where));
  job.done.catch((e) => notice(e?.code === 'quota_exceeded' ? '저장 공간이 가득 찼습니다. 지난 프로젝트를 지워 주세요.' : '저장하지 못했습니다. 새로 열면 지금 내용이 사라질 수 있습니다.'));
  writing.set(where, job);
  return job.done;
}
function save(name, obj) {
  if (name !== 'projects') obj.open = opens(obj).length > 0;
  data[name].set(obj.id, obj);
  rev.set(obj.id, (rev.get(obj.id) ?? 0) + 1);
  draw();
  return store(path(name, obj.id), obj);
}
const saveSettings = () => store(path('settings'), data.settings);

/** 저장소가 준 값으로 채우되 객체는 그대로 둔다. 화면의 버튼이 붙잡고 있는 객체가 낡지 않게 한다. */
function refill(obj, value) {
  for (const k of Object.keys(obj)) delete obj[k];
  return Object.assign(obj, clone(value));
}
function take(name, snap, canRemove) {
  for (const c of snap.docChanges()) {
    const id = c.doc.id;
    if (writing.has(path(name, id)) || [...live.values()].some((l) => l.owner === id)) continue;
    if (c.type === 'removed') { if (canRemove) data[name].delete(id); continue; }
    data[name].set(id, refill(data[name].get(id) ?? {}, c.doc.data()));
    rev.set(id, (rev.get(id) ?? 0) + 1);
  }
  draw();
}
const lost = () => notice('저장된 내용과 연결이 끊겼습니다. 화면을 다시 열어 주세요.');
function watch(pid) {
  if (!db || watched.has(pid)) return;
  watched.add(pid);
  db.collection(`${base}/lists/tasks`).where('project', '==', pid).onSnapshot((s) => take('tasks', s, true), lost);
}
function notice(text) {
  $('#notice').textContent = text;
  $('#notice').hidden = !text;
}

/* ========== 실행: 대화 ========== */
const ais = () => roster(data.settings);
const aiOf = (id) => ais().find((a) => a.id === id) ?? { id, name: '지운 AI', job: '', role: '', can: [], fill: '#5a606c', gone: true };
const names = () => Object.fromEntries(ais().map((a) => [a.id, a.name]));
const failed = (e) => (e?.code === 'cancelled' ? { state: 'stop', err: '멈췄습니다', fix: '' } : (({ msg, fix }) => ({ state: 'fail', err: msg, fix }))(explain(e, e?.server)));
const show = (key, text) => {
  const l = live.get(key), el = document.getElementById(`live-${key}`);
  if (l) l.text = text;
  if (el) el.replaceChildren(markdown(visible(text)));
};
/** 한 번의 호출을 이름표와 함께 돌린다. 화면을 옮겨도 계속된다. */
async function running(key, owner, work) {
  if (live.has(key)) return;
  const ctl = new AbortController();
  live.set(key, { ctl, owner, text: '' });
  draw();
  try { await work(ctl.signal, ({ text }) => show(key, text)); } finally { live.delete(key); rev.set(owner, (rev.get(owner) ?? 0) + 1); draw(); }
}
const stop = (key) => live.get(key)?.ctl.abort();

async function answer(turn, id, { claudeInstead = false } = {}) {
  const ai = aiOf(id), key = `${turn.id}-${id}`;
  await running(key, turn.id, async (signal, onText) => {
    turn.answers[id] = { state: 'run', at: Date.now(), tab };
    save('turns', turn);
    try {
      const before = [...data.turns.values()].filter((t) => t.chat === turn.chat && t.at < turn.at).sort((a, b) => a.at - b.at);
      const extra = await Promise.all((turn.data ?? []).map(mine));
      const from = turn.from && data.turns.get(turn.from);
      const content = from ? crossPrompt(from, ai, names()) : [turn.q, ...extra].join('\n\n');
      const r = await ask(ai, [...history(before, ai, names()), { role: 'user', content }], { signal, onText, claudeInstead, search: turn.search && !extra.length });
      const got = readReply(r.text, ai.can, `${key}-${newId()}`);
      turn.answers[id] = { state: 'done', at: Date.now(), by: r.by, cut: r.cut, sources: r.sources, instead: claudeInstead && ai.via !== 'claude', ...got };
    } catch (e) { turn.answers[id] = { ...failed(e), at: Date.now() }; }
    await save('turns', turn).catch(() => {});
  });
}
function send(q, ids, options = {}) {
  const turn = { id: newId(), chat: ui.chat, at: Date.now(), q, ais: ids, answers: {}, data: options.data ?? [], search: Boolean(options.search), ...(options.from ? { from: options.from } : {}) };
  for (const id of ids) turn.answers[id] = { state: 'run', at: Date.now(), tab };
  save('turns', turn);
  for (const id of ids) answer(turn, id);
  return turn;
}
const sum = (turn) => running(`${turn.id}-sum`, turn.id, async (signal, onText) => {
  turn.sum = { state: 'run', at: Date.now(), tab };
  save('turns', turn);
  try {
    const sample = await use('sample');
    if (!sample) throw { code: 'no_claude' };
    const r = await sample(sumPrompt(turn, names()), { cache: false, signal, onText });
    turn.sum = { state: 'done', text: r.text.trim() };
  } catch (e) { turn.sum = failed(e); }
  await save('turns', turn).catch(() => {});
});

/* ========== 실행: 프로젝트 ========== */
const tasksOf = (pid) => [...data.tasks.values()].filter((t) => t.project === pid).sort((a, b) => a.order - b.order);
const LATE = 6 * 60e3;
/** 저장된 상태와 지금 이 화면에서 정말 도는지를 함께 본다. */
function stateOf(x, key) {
  if (x.state !== 'run' || live.has(key)) return x.state;
  return Date.now() - (x.at ?? 0) > LATE || x.tab === tab ? 'lost' : 'away';
}
/** 새로고침한 화면은 같은 화면으로 본다. */
const tab = (() => { try { return (sessionStorage.tab ??= newId()); } catch { return newId(); } })();

async function plan(goal, ids) {
  const p = { id: newId(), at: Date.now(), goal, ais: ids, title: goal.split('\n')[0].slice(0, 40), state: 'planning', tab };
  save('projects', p);
  location.hash = `p-${p.id}`;
  await makePlan(p);
}
const makePlan = (p) => running(p.id, p.id, async (signal) => {
  Object.assign(p, { state: 'planning', at: Date.now(), tab, err: '' });
  save('projects', p);
  try {
    const sample = await use('sample');
    if (!sample) throw { code: 'no_claude' };
    const can = ais().filter((a) => p.ais.includes(a.id));
    const got = readPlan(await sample.json(planPrompt(p.goal, can), { cache: false, signal }), can);
    if (!got) throw { code: 'invalid_json' };
    for (const t of tasksOf(p.id)) drop('tasks', t.id);
    const key = (id) => `${p.id}-${id.replace(/[^\w-]/g, '')}`;
    got.tasks.forEach((t, i) => save('tasks', { id: key(t.id), project: p.id, order: i, ai: t.ai, title: t.title, brief: t.brief, after: t.after.map(key), reads: t.reads, state: 'wait' }));
    Object.assign(p, { title: got.title || p.title, state: 'ready' });
  } catch (e) { Object.assign(p, { state: 'noplan', err: failed(e).err }); }
  await save('projects', p).catch(() => {});
});
function drop(name, id) {
  data[name].delete(id);
  db?.doc(path(name, id)).delete().catch(() => notice('지우지 못했습니다. 다시 해 주세요.'));
}

function start(p) {
  p.state = 'run';
  save('projects', p);
  pump(p.id);
}
/** 시작할 수 있는 일을 모두 시작한다. 일이 끝날 때마다 다시 부른다. */
function pump(pid) {
  const p = data.projects.get(pid);
  if (p?.state !== 'run') return;
  const tasks = tasksOf(pid), done = new Set(tasks.filter((t) => t.state === 'done').map((t) => t.id));
  for (const t of tasks) if (t.state === 'wait' && t.after.every((k) => done.has(k))) work(p, t);
  if (tasks.length && done.size === tasks.length && !live.has(`${pid}-review`)) review(p);
}
const work = (p, t, { claudeInstead = false } = {}) => running(t.id, t.id, async (signal, onText) => {
  const ai = aiOf(t.ai), all = tasksOf(p.id), again = t.again;
  Object.assign(t, { state: 'run', at: Date.now(), tab, err: '', fix: '' });
  save('tasks', t);
  try {
    const before = t.after.map((k) => all.find((x) => x.id === k)).filter(Boolean);
    const extra = await Promise.all(t.reads.filter((r) => r !== 'web').map(mine));
    // 내 일정이나 메일이 섞인 내용은 웹 검색에 쓰지 않는다
    t.own = extra.length > 0 || before.some((b) => b.own);
    const search = t.reads.includes('web') && !t.own;
    const r = await ask(ai, [{ role: 'user', content: taskPrompt(p, t, before, extra, again) }], { signal, onText, search, claudeInstead });
    const got = readReply(r.text, ai.can, `${t.id}-${newId()}`);
    const kept = (t.actions ?? []).filter((a) => a.state !== 'open');
    Object.assign(t, { state: 'done', text: got.text, bad: got.bad, actions: [...kept, ...got.actions], by: r.by, cut: r.cut, sources: r.sources, instead: claudeInstead && ai.via !== 'claude', at: Date.now(), again: null, notion: '' });
  } catch (e) { Object.assign(t, failed(e), { at: Date.now() }); }
  await save('tasks', t).catch(() => {});
}).then(() => pump(p.id));

function retry(t, options) {
  const p = data.projects.get(t.project);
  p.state = 'run';
  save('projects', p);
  work(p, t, options);
}
function redo(t, note) {
  const p = data.projects.get(t.project);
  t.again = { text: t.text ?? '', note, sent: (t.actions ?? []).filter((a) => a.state !== 'open' && a.state !== 'skip').map(({ kind, title, subject }) => ({ kind, title: title ?? subject })) };
  delete p.review;
  p.state = 'run';
  save('projects', p);
  work(p, t);
}
const review = (p) => running(`${p.id}-review`, p.id, async (signal) => {
  p.review = { state: 'run', at: Date.now(), tab };
  save('projects', p);
  try {
    const sample = await use('sample');
    if (!sample) throw { code: 'no_claude' };
    const tasks = tasksOf(p.id), ids = new Set(tasks.map((t) => t.id));
    const r = await sample.json(reviewPrompt(p, tasks.map((t) => ({ ...t, key: t.id })), names()), { cache: false, signal });
    const words = (x) => (Array.isArray(x) ? x.map(String).filter((s) => s.trim()).slice(0, 5) : []);
    p.review = { state: 'done', overview: String(r?.overview ?? ''), decisions: words(r?.decisions),
      fixes: (Array.isArray(r?.fixes) ? r.fixes : []).filter((f) => f && ids.has(f.task) && f.note).slice(0, 6).map((f) => ({ task: f.task, note: String(f.note) })) };
  } catch (e) { p.review = failed(e); }
  p.state = 'done';
  await save('projects', p).catch(() => {});
});

/* ========== 승인 ========== */
const opens = (x) => [...(x.actions ?? []), ...Object.values(x.answers ?? {}).flatMap((a) => a.actions ?? [])].filter((a) => ['open', 'sending', 'unknown'].includes(a.state));
const find = (x, id) => [...(x.actions ?? []), ...Object.values(x.answers ?? {}).flatMap((a) => a.actions ?? [])].find((a) => a.id === id);
const busy = new Set();

/** 보내기 전에 '보내는 중'을 먼저 저장한다. 결과가 불확실하면 다시 보내지 않고 사람에게 묻는다. */
async function execute(name, x, a, server, tool, input, done) {
  if (busy.has(a.id)) return;
  busy.add(a.id);
  const was = a.state;
  // 기다리는 동안 저장소가 새 사본을 줄 수 있어, 쓸 때마다 지금 것을 다시 찾는다
  const put = (change) => { const now = data[name].get(x.id) ?? x; Object.assign(find(now, a.id) ?? a, change); return save(name, now); };
  try {
    if (db) {
      const there = await db.doc(path(name, x.id)).get().catch(() => null);
      const other = there?.exists && find(there.data(), a.id);
      if (other && other.state !== was && other.state !== 'open') { put(clone(other)).catch(() => {}); return toast('다른 화면에서 이미 처리했습니다'); }
    }
    try { await put({ state: 'sending', err: '' }); } catch { put({ state: was, err: '기록을 남기지 못해 보내지 않았습니다.' }).catch(() => {}); return; }
    const r = await call(server, tool, input, { cache: false });
    put({ state: 'done', url: linkOf(r), said: done }).catch(() => {});
    toast(done);
  } catch (e) {
    put({ state: didNotRun(e) ? 'open' : 'unknown', err: explain(e, server).msg }).catch(() => {});
  } finally {
    busy.delete(a.id);
    draw();
  }
}
const NOTION = { title: '제목', status: '상태', ready: '검수대기', format: '형식', date: '게시일', caption: '캡션' };
const RUN = {
  event: (n, x, a) => execute(n, x, a, 'Google Calendar', 'create_event', { summary: a.title, startTime: `${a.start}:00`, endTime: `${a.end}:00`, timeZone: TZ, ...(a.note ? { description: a.note } : {}) }, '캘린더에 등록했습니다'),
  mail: (n, x, a) => execute(n, x, a, 'Gmail', 'create_draft', { ...(a.to ? { to: a.to.split(/[,\s]+/).filter((s) => /@/.test(s)) } : {}), subject: a.subject, body: a.body }, 'Gmail 초안으로 저장했습니다'),
  notion: (n, x, a) => execute(n, x, a, 'Notion', 'notion-create-pages', {
    parent: { type: 'data_source_id', data_source_id: data.settings.notion },
    pages: [{
      properties: { [NOTION.title]: a.title, [NOTION.status]: NOTION.ready, [NOTION.format]: a.channel, [NOTION.caption]: a.text, ...(a.date ? { [`date:${NOTION.date}:start`]: a.date } : {}) },
      content: [a.text, a.image ? `## 사진\n${a.image}` : ''].filter(Boolean).join('\n\n'),
    }],
  }, `Notion에 '${NOTION.ready}'로 올렸습니다`),
};
async function picture(name, x, a) {
  if (busy.has(a.id)) return;
  busy.add(a.id);
  draw();
  const change = { err: '' };
  try {
    const r = await call(GATE, 'generate_ai_gateway_image', { teamId: await team(), model: 'meta/muse-image-2.0', prompt: a.image.slice(0, 3900), n: 1, outputFormat: 'jpeg' }, { cache: false });
    const got = imageOf(r);
    if (!got) throw { code: 'input', server: GATE, message: '사진이 오지 않았습니다' };
    const raw = atob(got.data), bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    const assets = await use('assets');
    if (!assets) throw { code: 'input', server: GATE, message: '사진을 저장할 수 없는 화면입니다' };
    change.img = (await assets.upload(new Blob([bytes], { type: got.mimeType || 'image/jpeg' }))).id;
  } catch (e) { change.err = e?.server ? explain(e, e.server).msg : '사진을 저장하지 못했습니다.'; }
  busy.delete(a.id);
  const now = data[name].get(x.id) ?? x;
  Object.assign(find(now, a.id) ?? a, change);
  save(name, now).catch(() => {});
}

const WEEK = '일월화수목금토';
const day = (s) => { const d = new Date(s); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`; };
const span = (a) => (a.start.slice(0, 10) === a.end.slice(0, 10) ? `${day(a.start)} ${a.start.slice(11)}–${a.end.slice(11)}` : `${day(a.start)} ${a.start.slice(11)} – ${day(a.end)} ${a.end.slice(11)}`);
const codeUrl = (a) => `https://claude.ai/code?${new URLSearchParams({ prompt: a.prompt, ...(data.settings.repo ? { repositories: data.settings.repo } : {}) })}`;

const FIELDS = {
  event: [['title', '제목'], ['start', '시작', 'datetime-local'], ['end', '끝', 'datetime-local'], ['note', '메모', 'area']],
  mail: [['to', '받는 사람'], ['subject', '제목'], ['body', '본문', 'area']],
  post: [['title', '이름'], ['channel', '올릴 곳', 'pick'], ['date', '올릴 날짜', 'date'], ['text', '글', 'area'], ['image', '사진 설명', 'area']],
  code: [['title', '이름'], ['prompt', '지시', 'area']],
};
function editForm(name, x, a) {
  const inputs = {};
  const form = h('form', { class: 'stack', onsubmit: (e) => {
    e.preventDefault();
    const next = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    if (a.kind === 'event' && !(next.title && next.start && next.end > next.start)) return toast('제목을 쓰고, 끝을 시작보다 늦게 맞춰 주세요');
    Object.assign(a, next, { err: '' });
    ui.edit = '';
    save(name, x).catch(() => {});
  } }, FIELDS[a.kind].map(([k, label, type]) => {
    const el = type === 'area' ? h('textarea', { rows: Math.min(14, 3 + Math.round((a[k] ?? '').length / 45)), value: a[k] ?? '' })
      : type === 'pick' ? h('select', {}, CHANNELS.map((c) => h('option', { value: c, selected: c === a[k] }, c)))
      : h('input', { type: type ?? 'text', value: a[k] ?? '' });
    inputs[k] = el;
    return h('label', { class: 'field' }, h('span', {}, label), el);
  }), h('div', { class: 'row' }, h('button', { class: 'primary' }, '고친 내용 저장'), btn('그만두기', () => { ui.edit = ''; touch(x); }, 'plain')));
  return form;
}
const touch = (x) => { rev.set(x.id, (rev.get(x.id) ?? 0) + 1); draw(); };

function card(name, x, a, from) {
  const box = h('section', { class: `ask ${a.state}`, 'aria-label': KIND[a.kind] });
  const title = a.kind === 'mail' ? a.subject || '(제목 없음)' : a.title;
  const head = h('header', {}, h('small', {}, [KIND[a.kind], a.kind === 'post' ? a.channel : '', from].filter(Boolean).join(' · ')), h('h3', {}, title));
  if (ui.edit === a.id) { box.append(head, editForm(name, x, a)); return box; }

  const long = (text) => (text.length > 420 ? h('details', { class: 'fold' }, h('summary', {}, `${text.slice(0, 90).replace(/\s+/g, ' ')}…`), h('p', { class: 'body' }, text)) : h('p', { class: 'body' }, text));
  const body = {
    event: () => [h('p', { class: 'lead' }, span(a)), a.note && h('p', { class: 'body' }, a.note)],
    mail: () => [h('p', { class: 'soft' }, `받는 사람: ${a.to || '비어 있음'}`), long(a.body)],
    post: () => [a.date && h('p', { class: 'lead' }, day(`${a.date}T00:00`)), long(a.text),
      a.img ? h('img', { src: `/_blob/${a.img}`, alt: a.image, loading: 'lazy' }) : a.image && h('p', { class: 'soft' }, `사진: ${a.image}`)],
    code: () => [long(a.prompt), !data.settings.repo && h('p', { class: 'soft' }, '저장소는 열린 화면에서 고르거나 연결 화면에서 미리 정할 수 있습니다.')],
  }[a.kind]();
  box.append(head, h('div', { class: 'post' }, body));
  if (a.err) box.append(h('p', { class: 'problem' }, a.err));

  const close = (state, said) => () => { Object.assign(a, { state, said, err: '' }); save(name, x).catch(() => {}); };
  if (a.state === 'done' || a.state === 'skip') {
    box.append(h('p', { class: a.state === 'done' ? 'good' : 'soft' }, a.said || '끝냈습니다', a.url && /^https:/.test(a.url) ? [' ', link('열어 보기', a.url, '')] : ''));
    return box;
  }
  if (a.state === 'sending' && busy.has(a.id)) { box.append(h('p', { class: 'soft', role: 'status' }, '보내는 중입니다')); return box; }
  if (a.state === 'sending' || a.state === 'unknown') {
    box.append(h('p', {}, '실제로 처리됐는지 확인하지 못했습니다. 두 번 보내지 않도록 멈춰 두었으니 직접 확인해 주세요.'),
      h('div', { class: 'row' }, btn('이미 처리돼 있음', close('done', '직접 확인했습니다')), btn('안 돼 있음', close('open', ''))));
    return box;
  }

  const over = a.kind === 'post' && a.channel === 'Threads' ? threadsLength(a.text) - 500 : 0;
  if (over > 0) box.append(h('p', { class: 'problem' }, `Threads는 500자까지입니다. ${over}자를 줄여 주세요.`));
  const run = (label, kind) => btn(label, () => RUN[kind](name, x, a), 'mine', { disabled: busy.has(a.id) });
  const buttons = {
    event: () => [run('캘린더에 등록', 'event')],
    mail: () => [run('Gmail 초안으로 저장', 'mail')],
    post: () => [
      a.channel === 'Threads' ? over <= 0 && link('Threads에서 올리기', `https://www.threads.com/intent/post?text=${encodeURIComponent(a.text)}`, 'button mine') : btn('글 복사', () => copy(a.text), 'mine'),
      data.settings.notion && btn('Notion에 올리기', () => RUN.notion(name, x, a), '', { disabled: busy.has(a.id) }),
      a.image && btn(busy.has(a.id) ? '사진 만드는 중' : a.img ? '사진 다시 만들기' : 'Muse로 사진 만들기', () => picture(name, x, a), '', { disabled: busy.has(a.id) }),
      btn('올렸어요', close('done', '직접 올렸습니다'))],
    code: () => [link('Claude Code에서 열기', codeUrl(a), 'button mine'), btn('지시 복사', () => copy(a.prompt)), btn('맡겼어요', close('done', 'Claude Code에 맡겼습니다'))],
  }[a.kind]();
  box.append(h('div', { class: 'row' }, buttons, btn('고치기', () => { ui.edit = a.id; touch(x); }, 'plain'), btn('빼기', close('skip', '뺐습니다'), 'plain')));
  if (a.kind === 'mail') box.append(h('small', {}, '초안만 저장합니다. 보내기는 Gmail에서 직접 합니다.'));
  return box;
}

/* ========== 화면 ========== */
const ui = { chat: newId(), draft: '', goal: '', pick: null, data: [], search: false, edit: '', tab: {}, found: null, models: {}, testing: new Set() };
const main = $('#main'), sheet = $('#sheet');
let view = '', slots = {}, queued = false, sheetTask = '';

const route = () => location.hash.slice(1) || 'chat';
function draw() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => { queued = false; paint(); });
}
function paint() {
  const now = route(), pid = now.startsWith('p-') ? now.slice(2) : '';
  const name = pid ? 'project' : ['chat', 'projects', 'mine', 'links'].includes(now) ? now : 'chat';
  if (view !== now) {
    view = now;
    slots = {};
    main.className = `view-${name}`;
    main.replaceChildren();
    SETUP[name](pid);
    window.scrollTo(0, 0);
  }
  DRAW[name](pid);
  for (const a of document.querySelectorAll('#tabs a')) {
    if (a.hash.slice(1) === (pid ? 'projects' : name)) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const n = asks().reduce((s, g) => s + g.list.length, 0);
  $('#count').textContent = n;
  $('#count').hidden = !n;
  if (sheetTask) drawSheet();
}
/** 바뀐 것만 새로 그린다. 글을 쓰고 있는 칸은 건드리지 않는다. */
function keyed(box, items, build) {
  const old = new Map([...box.children].map((el) => [el.dataset.key, el]));
  let at = box.firstElementChild;
  for (const { key, ver, item } of items) {
    let el = old.get(key);
    old.delete(key);
    const typing = el && el.contains(document.activeElement) && document.activeElement.matches('input, textarea, select');
    if (!el || (el.dataset.ver !== ver && !typing)) {
      const fresh = build(item);
      fresh.dataset.key = key;
      fresh.dataset.ver = ver;
      if (el) { if (at === el) at = fresh; el.replaceWith(fresh); }
      el = fresh;
    }
    if (at === el) at = at.nextElementSibling; else box.insertBefore(el, at);
  }
  for (const el of old.values()) el.remove();
}
const isLive = (owner) => [...live.entries()].filter(([, l]) => l.owner === owner).map(([k]) => k).join();
const ver = (x) => [rev.get(x.id) ?? 0, isLive(x.id), ui.edit, busy.has(x.id), opens(x).map((a) => busy.has(a.id)), data.settings.repo, data.settings.notion,
  x.answers ? x.ais.map((id) => stateOf(x.answers[id] ?? {}, `${x.id}-${id}`)) : stateOf(x, x.id)].join('|');
const slot = (name, el) => { slots[name] = el; return el; };

const paintName = (ai) => ({ style: { '--c': `var(--${ai.custom ? 'other' : ai.id}, ${ai.fill})` } });
const needsLink = (ai) => ai.via === 'vercel' && data.settings.links?.[ai.id]?.ok === false;

function pickAis(chosen, onchange, only = () => true) {
  return h('div', { class: 'who', role: 'group', 'aria-label': '맡길 AI' }, ais().filter(only).map((ai) => h('label', paintName(ai),
    h('input', { type: 'checkbox', checked: chosen.includes(ai.id), onchange: (e) => onchange(ai.id, e.target.checked) }),
    h('span', {}, h('b', {}, ai.name), h('small', { class: needsLink(ai) ? 'warn' : '' }, needsLink(ai) ? '연결 필요' : ai.job)))));
}
const toggle = (list, id, on) => (on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id));

const sourcesOf = (list) => list?.length > 0 && h('details', { class: 'sources' }, h('summary', {}, `출처 ${list.length}곳`), h('ul', {}, list.map((s) => h('li', {}, link(s.title || s.url, s.url, '')))));
const fixLink = (fix) => (fix === 'auth' || fix === 'pay') && h('a', { class: 'button', href: '#links' }, '연결 방법 보기');
const doc = (text) => { const el = h('div', { class: 'doc' }); el.append(markdown(text)); return el; };

/* ---------- 대화 ---------- */
const EXAMPLES = [
  ['같은 질문을 셋에게', '1인 사업자가 새 서비스를 알리는 첫 달 계획을 세워 줘. 하루에 쓸 수 있는 시간은 1시간이야.'],
  ['글과 일정까지', '다음 주에 올릴 Threads 글 두 개를 쓰고, 쓸 시간을 캘린더에 잡아 줘.'],
  ['의견 비교', '유료 구독과 한 번 결제 중 무엇이 나은지, 어떤 조건에서 답이 바뀌는지 알려 줘.'],
];
function setupChat() {
  const box = h('textarea', { id: 'ask', rows: 1, placeholder: '무엇을 물어볼까요?', value: ui.draft, 'aria-label': '질문', oninput: (e) => { ui.draft = e.target.value; grow(e.target); },
    onkeydown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) { e.preventDefault(); submit(); } } });
  const grow = (el) => { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, window.innerHeight * .35)}px`; };
  const submit = () => {
    const q = ui.draft.trim(), ids = picked();
    if (!q) return box.focus();
    if (!ids.length) return toast('물어볼 AI를 하나 이상 고르세요');
    ui.draft = box.value = '';
    grow(box);
    const turn = send(q, ids, { data: [...ui.data], search: ui.search });
    paint();
    document.querySelector(`[data-key="${turn.id}"]`)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  main.append(slot('past', h('section', { class: 'past' })),
    slot('intro', h('section', { class: 'intro' }, h('h1', {}, '한 번 묻고, 나란히 봅니다'), h('p', {}, '고른 AI가 같은 질문에 각자 답합니다. 답을 서로 검토하게 하거나 하나로 정리할 수 있습니다.'),
      h('div', { class: 'examples' }, EXAMPLES.map(([t, q]) => btn([h('b', {}, t), h('span', {}, q)], () => { ui.draft = box.value = q; grow(box); box.focus(); }))))),
    slot('turns', h('div', { class: 'turns' })),
    h('form', { class: 'composer', onsubmit: (e) => { e.preventDefault(); submit(); } }, h('div', { class: 'picks' }, slot('pick', h('div')), slot('opts', h('div', { class: 'opts' }))),
      h('div', { class: 'send' }, box, h('button', { class: 'primary' }, '보내기'))));
  setTimeout(() => grow(box));
}
const picked = () => (ui.pick ?? data.settings.pick ?? ['claude', 'muse', 'gemini']).filter((id) => ais().some((a) => a.id === id && a.talk));
function drawChat() {
  const all = [...data.turns.values()].sort((a, b) => a.at - b.at), now = all.filter((t) => t.chat === ui.chat);
  slots.intro.hidden = now.length > 0;
  keyed(slots.turns, now.map((t) => ({ key: t.id, ver: `${ver(t)}|${ui.tab[t.id] ?? ''}`, item: t })), turnView);
  once('pick', JSON.stringify([picked(), ais().map((a) => [a.id, needsLink(a)])]), () => pickAis(picked(), (id, on) => {
    ui.pick = data.settings.pick = toggle(picked(), id, on);
    saveSettings();
  }, (a) => a.talk));
  once('opts', JSON.stringify([ui.data, ui.search]), () => {
    const opt = (label, on, set) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: on, onchange: (e) => { set(e.target.checked); draw(); } }), label);
    return [opt('내 일정', ui.data.includes('calendar'), (v) => { ui.data = toggle(ui.data, 'calendar', v); if (v) ui.search = false; }),
      opt('받은 메일', ui.data.includes('mail'), (v) => { ui.data = toggle(ui.data, 'mail', v); if (v) ui.search = false; }),
      opt('웹 검색', ui.search, (v) => { ui.search = v; if (v) ui.data = []; })];
  });
  const chats = new Map();
  for (const t of all) if (!chats.has(t.chat)) chats.set(t.chat, t);
  const old = [...chats.values()].filter((t) => t.chat !== ui.chat).reverse();
  slots.past.hidden = !old.length && !now.length;
  once('past', JSON.stringify([old.map((t) => t.id), now.length > 0]), () => [
    old.length > 0 && h('details', {}, h('summary', {}, '지난 대화'), h('ul', {}, old.map((t) => h('li', {}, btn([h('span', {}, t.q.slice(0, 60)), h('small', {}, shortDate(t.at))], () => { ui.chat = t.chat; draw(); window.scrollTo(0, 0); }, 'plain'))))),
    now.length > 0 && btn('새 대화', () => { ui.chat = newId(); draw(); window.scrollTo(0, 0); })]);
}
/** 값이 같으면 그대로 두고, 바뀌면 안을 새로 채운다. */
function once(name, now, build) {
  const el = slots[name];
  if (el.dataset.ver === now) return;
  const id = document.activeElement?.closest?.('label')?.textContent, inside = el.contains(document.activeElement);
  el.dataset.ver = now;
  el.replaceChildren(...[build()].flat(2).filter(Boolean));
  if (inside && id) [...el.querySelectorAll('label')].find((l) => l.textContent === id)?.querySelector('input')?.focus();
}

function turnView(t) {
  const shown = ui.tab[t.id] ?? t.ais.find((id) => t.answers[id]?.state === 'done') ?? t.ais[0];
  const done = t.ais.filter((id) => t.answers[id]?.state === 'done'), going = t.ais.some((id) => live.has(`${t.id}-${id}`));
  const extra = [...(t.data ?? []).map((d) => READS[d]), t.search ? READS.web : ''].filter(Boolean);
  const box = h('article', { class: 'turn' },
    h('h2', { class: 'q' }, t.q), extra.length > 0 && h('small', {}, `함께 본 것: ${extra.join(', ')}`),
    t.ais.length > 1 && h('div', { class: 'tabs', role: 'group', 'aria-label': '답을 볼 AI' }, t.ais.map((id) => btn([h('i'), aiOf(id).name], () => { ui.tab[t.id] = id; draw(); }, `st-${stateOf(t.answers[id] ?? {}, `${t.id}-${id}`)}`, { 'aria-pressed': String(id === shown), ...paintName(aiOf(id)) }))),
    h('div', { class: 'answers', 'data-n': t.ais.length }, t.ais.map((id) => answerView(t, id, id === shown))));
  if (t.sum) {
    const key = `${t.id}-sum`, st = stateOf(t.sum, key);
    box.append(h('section', { class: 'sum' }, h('h3', {}, 'Duet의 정리'),
      st === 'done' ? doc(t.sum.text) : st === 'run' ? h('div', { class: 'doc', id: `live-${key}` }, live.get(key)?.text ? markdown(live.get(key).text) : h('p', { class: 'soft' }, '답을 맞대어 보는 중')) : h('p', { class: 'problem' }, t.sum.err || '정리하다가 멈췄습니다')));
  }
  box.append(h('div', { class: 'row' },
    going && btn('모두 멈추기', () => t.ais.forEach((id) => stop(`${t.id}-${id}`))),
    !going && done.length > 1 && [
      btn(t.sum ? '다시 정리하기' : '하나로 정리하기', () => sum(t), '', { disabled: live.has(`${t.id}-sum`) }),
      btn('서로 검토시키기', () => { const n = send('서로의 답을 검토하고 고친 답을 내 줘', done, { from: t.id }); paint(); document.querySelector(`[data-key="${n.id}"]`)?.scrollIntoView({ block: 'start' }); })],
    !going && done.length > 0 && btn('프로젝트로 만들기', () => {
      const best = t.sum?.state === 'done' ? t.sum.text : t.answers[shown]?.text ?? '';
      ui.goal = `${t.q}\n\n참고할 결론:\n${best.slice(0, 3000)}`;
      location.hash = 'projects';
    }, 'plain')));
  return box;
}
function answerView(t, id, on) {
  const ai = aiOf(id), a = t.answers[id] ?? { state: 'lost' }, key = `${t.id}-${id}`, st = stateOf(a, key);
  const box = h('section', { class: `answer ${on ? 'on' : ''}`, ...paintName(ai) });
  box.append(h('header', {}, h('h3', {}, ai.name), h('small', {}, a.instead ? 'Claude가 대신 씀' : st === 'done' && a.by !== 'Claude' ? a.by?.split('/').at(-1) : '')));
  if (st === 'run') {
    box.append(h('div', { class: 'doc', id: `live-${key}` }, live.get(key)?.text ? markdown(visible(live.get(key).text)) : h('p', { class: 'soft wait' }, '답을 쓰는 중')),
      h('div', { class: 'row' }, btn('멈추기', () => stop(key), 'plain')));
  } else if (st === 'done') {
    box.append(doc(a.text || '아래 제안을 확인해 주세요.'), sourcesOf(a.sources) || '');
    if (a.cut) box.append(h('p', { class: 'problem' }, '길이 제한에 걸려 중간에 끊겼습니다.'));
    if (a.bad) box.append(h('p', { class: 'problem' }, `형식이 맞지 않아 읽지 못한 제안이 ${a.bad}개 있습니다.`));
    box.append(...a.actions.map((x) => card('turns', t, x)), h('div', { class: 'row' }, btn('복사', () => copy(a.text), 'plain'), btn('다시 답하기', () => answer(t, id), 'plain')));
  } else if (st === 'away') box.append(h('p', { class: 'soft' }, '다른 화면에서 답을 받는 중입니다.'), h('div', { class: 'row' }, btn('여기서 다시 하기', () => answer(t, id), 'plain')));
  else box.append(...trouble(a, ai, () => answer(t, id), () => answer(t, id, { claudeInstead: true })));
  return box;
}
function trouble(a, ai, again, instead) {
  return [h('p', { class: a.state === 'stop' ? 'soft' : 'problem' }, a.err || '화면이 닫혀 중간에 멈췄습니다.'),
    h('div', { class: 'row' }, fixLink(a.fix), btn('다시 하기', again), ai.via !== 'claude' && a.state === 'fail' && btn('이번만 Claude에게', instead))];
}

/* ---------- 프로젝트 ---------- */
function setupProjects() {
  const goal = h('textarea', { id: 'goal', rows: 5, value: ui.goal, placeholder: '예: 새 전자책을 알리고 싶어. 시장을 조사하고, 소개 화면 시안과 Threads 글 3개, 2주 일정까지 만들어 줘.', oninput: (e) => { ui.goal = e.target.value; } });
  main.append(h('section', { class: 'stack new' }, h('h1', {}, '무엇을 끝내고 싶나요?'),
    h('form', { class: 'stack', onsubmit: (e) => {
      e.preventDefault();
      const text = ui.goal.trim(), ids = crew();
      if (!text) return goal.focus();
      if (!ids.length) return toast('맡길 AI를 하나 이상 고르세요');
      ui.goal = '';
      plan(text, ids);
    } }, h('label', { class: 'field' }, h('span', {}, '의뢰'), goal), slot('crew', h('div')),
      h('div', { class: 'row' }, h('button', { class: 'primary' }, '계획 세우기'), h('small', {}, 'Duet이 일을 나눕니다. 확인한 뒤에 시작합니다.')))),
  slot('list', h('section')));
}
const crew = () => (ui.crew ?? ais().map((a) => a.id)).filter((id) => ais().some((a) => a.id === id));
function progress(p) {
  if (p.state === 'planning') return stateOf({ ...p, state: 'run' }, p.id) === 'lost' ? '계획을 세우다 멈춤' : '계획 세우는 중';
  if (p.state === 'noplan') return '계획을 세우지 못함';
  return { ready: '시작 전', run: '진행 중', pause: '멈춤', done: '끝남' }[p.state] ?? '';
}
function drawProjects() {
  once('crew', JSON.stringify([crew(), ais().map((a) => [a.id, needsLink(a)])]), () => pickAis(crew(), (id, on) => { ui.crew = toggle(crew(), id, on); }));
  const list = [...data.projects.values()].sort((a, b) => b.at - a.at);
  const waits = (p) => [...data.tasks.values()].filter((t) => t.project === p.id).reduce((n, t) => n + opens(t).length, 0);
  once('list', JSON.stringify(list.map((p) => [p.id, p.title, progress(p), waits(p)])), () => [h('h2', {}, '프로젝트'),
    list.length ? h('ul', { class: 'projects' }, list.map((p) => h('li', {}, h('a', { class: 'project', href: `#p-${p.id}` }, h('strong', {}, p.title), h('span', { class: 'meta' }, `${progress(p)} · ${shortDate(p.at)}`), waits(p) > 0 && h('span', { class: 'mine-tag' }, `내 차례 ${waits(p)}`)))))
      : h('p', { class: 'soft' }, '아직 없습니다. 첫 의뢰를 적어 보세요.')]);
}

function setupProject(pid) {
  watch(pid);
  for (const n of ['head', 'board', 'review', 'asks', 'files']) main.append(slot(n, h('section', { class: n === 'asks' ? 'asks' : n })));
}
function drawProject(pid) {
  const p = data.projects.get(pid);
  if (!p && !loaded) return once('head', 'wait', () => h('p', { class: 'soft' }, '불러오는 중'));
  if (!p) return once('head', 'none', () => [h('h1', {}, '프로젝트를 찾지 못했습니다'), h('p', {}, h('a', { href: '#projects' }, '프로젝트 목록으로'))]);
  const tasks = tasksOf(pid), states = tasks.map((t) => stateOf(t, t.id)), st = progress(p);
  const stuck = p.state === 'run' && !states.includes('run') && !states.includes('away') && !live.has(`${pid}-review`);
  const ready = tasks.some((t) => t.state === 'wait' && t.after.every((k) => data.tasks.get(k)?.state === 'done'));
  const allDone = tasks.length > 0 && tasks.every((t) => t.state === 'done'), now = () => data.projects.get(pid);

  once('head', JSON.stringify([p.title, p.goal, p.err, st, stuck, ready, allDone, states]), () => [
    h('p', { class: 'status', role: 'status' }, stuck && (ready || allDone) ? '화면이 닫혀 멈춤' : stuck ? '풀어야 할 문제가 있어 멈춤' : `${st}${tasks.length && p.state === 'run' ? ` (${states.filter((s) => s === 'done').length}/${tasks.length})` : ''}`),
    h('h1', {}, p.title), h('details', { class: 'fold' }, h('summary', {}, '의뢰 내용'), h('p', { class: 'body goal' }, p.goal)),
    p.err && h('p', { class: 'problem' }, p.err),
    h('div', { class: 'row' },
      p.state === 'ready' && btn('이대로 시작', () => start(now()), 'mine'),
      (p.state === 'noplan' || p.state === 'ready' || st === '계획을 세우다 멈춤') && btn('계획 다시 세우기', () => makePlan(now()), p.state === 'ready' ? 'plain' : 'primary'),
      stuck && (ready || allDone) && btn('이어 하기', () => pump(pid), 'mine'),
      p.state === 'run' && states.includes('run') && btn('모두 멈추기', () => { const x = now(); x.state = 'pause'; save('projects', x); tasks.forEach((t) => stop(t.id)); }),
      p.state === 'pause' && btn('다시 시작', () => { for (const t of tasksOf(pid)) if (['stop', 'fail'].includes(t.state)) { t.state = 'wait'; save('tasks', t); } start(now()); }, 'primary'),
      twice('지우기', '정말 지우기', () => { tasks.forEach((t) => { stop(t.id); drop('tasks', t.id); }); stop(pid); drop('projects', pid); location.hash = 'projects'; })),
    p.state === 'run' && !stuck && h('small', {}, '이 화면을 열어 두는 동안 진행됩니다. 닫으면 멈추고, 나중에 이어 할 수 있습니다.')]);

  const version = JSON.stringify([p.state, tasks.map((t) => [t.id, t.ai, t.title, stateOf(t, t.id), t.err, opens(t).length])]);
  once('board', version, () => (!tasks.length ? p.state === 'planning' && live.has(pid) && h('p', { class: 'soft wait' }, 'Duet이 의뢰를 읽고 일을 나누는 중') : p.state === 'ready' ? planView(p, tasks) : boardView(tasks)));
  once('review', JSON.stringify([p.review, live.has(`${pid}-review`)]), () => reviewView(p, tasks));
  const asking = tasks.flatMap((t) => opens(t).map((a) => ({ key: a.id, ver: ver(t), item: { t, a } })));
  slots.asks.hidden = !asking.length;
  if (!slots.asks.firstChild) slots.asks.append(h('h2', {}, '내 차례'), slot('cards', h('div', { class: 'cards' })));
  keyed(slots.cards, asking, ({ t, a }) => card('tasks', t, a, `${aiOf(t.ai).name}: ${t.title}`));
  const finished = tasks.filter((t) => t.text);
  once('files', JSON.stringify(finished.map((t) => [t.id, t.title, rev.get(t.id)])), () => finished.length > 0 && [h('h2', {}, '결과 문서'),
    h('ul', { class: 'projects' }, finished.map((t) => h('li', {}, h('button', { type: 'button', class: 'project', onclick: () => openSheet(t.id) }, h('strong', {}, t.title), h('span', { class: 'meta' }, `${aiOf(t.ai).name}${t.instead ? ' 자리를 Claude가 대신 씀' : ''}`)))))]);
}
function planView(p, tasks) {
  const title = (k) => tasks.find((t) => t.id === k)?.title;
  return h('ol', { class: 'plan' }, tasks.map((t) => h('li', paintName(aiOf(t.ai)),
    h('div', {}, h('b', {}, t.title), h('small', {}, [t.after.length ? `${t.after.map(title).filter(Boolean).map((x) => `'${x}'`).join(', ')} 다음에` : '바로 시작', ...t.reads.map((r) => `${READS[r]} 봄`)].join(' · ')),
      h('details', { class: 'fold' }, h('summary', {}, '맡길 내용'), h('p', { class: 'body' }, t.brief))),
    h('div', { class: 'row' }, h('label', {}, h('span', { class: 'quiet' }, `${t.title} 맡을 AI`), h('select', { onchange: (e) => { t.ai = e.target.value; save('tasks', t); } }, ais().map((a) => h('option', { value: a.id, selected: a.id === t.ai }, a.name)))),
      btn('빼기', () => { for (const x of tasks) if (x.after.includes(t.id)) { x.after = [...new Set([...x.after.filter((k) => k !== t.id), ...t.after])]; save('tasks', x); } drop('tasks', t.id); draw(); }, 'plain')))));
}
const SAY = { wait: '기다림', run: '하는 중', done: '끝남', fail: '문제 있음', stop: '멈춤', lost: '멈춤', away: '다른 화면에서 하는 중' };
function boardView(tasks) {
  const at = levels(tasks.map((t) => ({ ...t, key: t.id }))), cols = Math.max(...at.values()) + 1;
  const lanes = ais().map((a) => a.id).concat(tasks.map((t) => t.ai)).filter((id, i, l) => l.indexOf(id) === i && tasks.some((t) => t.ai === id));
  return h('div', { class: 'lanes', style: { '--cols': cols } }, lanes.map((id) => {
    const ai = aiOf(id), own = tasks.filter((t) => t.ai === id), n = own.reduce((s, t) => s + opens(t).length, 0);
    return h('section', { class: 'lane', ...paintName(ai) }, h('h3', {}, ai.name, h('small', {}, ai.job)),
      Array.from({ length: cols }, (_, c) => h('div', { class: 'cell' }, own.filter((t) => at.get(t.id) === c).map((t) => {
        const st = stateOf(t, t.id);
        return h('button', { type: 'button', class: `stop st-${st}`, onclick: () => openSheet(t.id) }, h('i', { 'aria-hidden': 'true' }), h('b', {}, t.title), h('span', { class: 'state' }, t.instead && st === 'done' ? 'Claude가 대신 씀' : SAY[st]), t.err && h('span', { class: 'note' }, t.err));
      }))),
      h('div', { class: 'end' }, n > 0 && btn(`내 차례 ${n}`, () => slots.asks.scrollIntoView({ block: 'start' }), 'mine-tag')));
  }));
}
function reviewView(p, tasks) {
  const r = p.review, key = `${p.id}-review`;
  if (!r) return null;
  if (live.has(key)) return h('p', { class: 'soft wait' }, 'Duet이 결과를 맞대어 보는 중');
  if (r.state !== 'done') return [h('p', { class: 'problem' }, r.err || '결과를 맞대어 보다가 멈췄습니다.'), btn('다시 보기', () => review(data.projects.get(p.id)))];
  return [h('h2', {}, 'Duet의 정리'), h('p', {}, r.overview),
    r.fixes.length > 0 && [h('h3', {}, '승인 전에 고칠 것'), h('ul', { class: 'fixes' }, r.fixes.map((f) => { const t = tasks.find((x) => x.id === f.task); return t && h('li', {}, h('p', {}, h('b', {}, `${t.title}: `), f.note), btn(`${aiOf(t.ai).name}에게 고치게 하기`, () => redo(t, f.note))); }))],
    r.decisions.length > 0 && [h('h3', {}, '직접 정할 것'), h('ul', {}, r.decisions.map((d) => h('li', {}, d)))]];
}

/* ---------- 결과 문서 ---------- */
function openSheet(id) {
  sheetTask = id;
  delete sheet.dataset.ver;
  drawSheet();
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('close', () => { sheetTask = ''; sheet.replaceChildren(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
function drawSheet() {
  const t = data.tasks.get(sheetTask), p = t && data.projects.get(t.project);
  if (!t || !p) return sheet.close();
  const v = `${t.id}|${ver(t)}`;
  if (sheet.dataset.ver === v || (sheet.contains(document.activeElement) && document.activeElement.matches('textarea, input, select') && sheet.dataset.ver?.startsWith(t.id) && !live.has(t.id))) return;
  sheet.dataset.ver = v;
  const ai = aiOf(t.ai), st = stateOf(t, t.id), html = t.text && htmlOf(t.text);
  const note = h('textarea', { rows: 3, placeholder: '무엇을 어떻게 고칠까요?', 'aria-label': '고칠 점' });
  const file = `${t.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60)}`;
  const saveAs = async (filename, body) => {
    const d = await use('downloads');
    if (!d) return copy(body, '이 화면에서는 파일로 저장할 수 없어 복사했습니다');
    d.save({ filename, data: body }).then(() => toast('저장했습니다'), (e) => { if (e?.code !== 'declined') toast('저장하지 못했습니다'); });
  };
  const body = h('div', { class: 'sheet-in', ...paintName(ai) },
    h('header', {}, h('div', {}, h('small', {}, `${ai.name} · ${t.instead && st === 'done' ? 'Claude가 대신 씀' : SAY[st]}`), h('h2', { id: 'sheet-title' }, t.title)), btn('닫기', () => sheet.close())),
    h('details', { class: 'fold' }, h('summary', {}, '맡긴 내용'), h('p', { class: 'body' }, t.brief)),
    st === 'run' && [h('div', { class: 'doc', id: `live-${t.id}` }, live.get(t.id)?.text ? markdown(visible(live.get(t.id).text)) : h('p', { class: 'soft wait' }, '일하는 중')), h('div', { class: 'row' }, btn('멈추기', () => stop(t.id)))],
    st === 'away' && h('div', { class: 'row' }, btn('여기서 다시 하기', () => retry(t))),
    ['fail', 'stop', 'lost'].includes(st) && h('div', { class: 'stack' }, trouble(t, ai, () => retry(t), () => retry(t, { claudeInstead: true }))),
    st === 'done' && [
      html && h('figure', { class: 'preview' }, h('iframe', { sandbox: 'allow-scripts', srcdoc: html, title: `${t.title} 미리보기` }), h('figcaption', { class: 'row' }, btn('HTML 저장', () => saveAs(`${file}.html`, html)))),
      doc(html ? t.text.replace(/```html[\s\S]*?```/, '') : t.text || '아래 제안을 확인해 주세요.'), sourcesOf(t.sources),
      t.cut && h('p', { class: 'problem' }, '길이 제한에 걸려 중간에 끊겼습니다.'), t.bad > 0 && h('p', { class: 'problem' }, `형식이 맞지 않아 읽지 못한 제안이 ${t.bad}개 있습니다.`),
      h('div', { class: 'row' }, btn('복사', () => copy(t.text)), btn('Markdown 저장', () => saveAs(`${file}.md`, `# ${t.title}\n\n${t.text}`)),
        t.notion ? link('Notion에서 보기', t.notion) : btn(busy.has(t.id) ? 'Notion에 저장 중' : 'Notion에 저장', () => toNotion(t), '', { disabled: busy.has(t.id) })),
      (t.actions ?? []).map((a) => card('tasks', t, a)),
      h('form', { class: 'stack redo', onsubmit: (e) => { e.preventDefault(); const text = note.value.trim(); if (!text) return note.focus(); document.activeElement.blur(); redo(t, text); } }, h('label', { class: 'field' }, h('span', {}, '고쳐서 다시 맡기기'), note), h('div', { class: 'row' }, h('button', {}, '다시 맡기기')))]);
  sheet.replaceChildren(body);
}
async function toNotion(t) {
  if (busy.has(t.id)) return;
  busy.add(t.id);
  touch(t);
  try {
    const r = await call('Notion', 'notion-create-pages', { creation_mode: 'draft', pages: [{ properties: { title: t.title }, content: t.text }] }, { cache: false });
    t = data.tasks.get(t.id) ?? t;
    t.notion = linkOf(r) || 'https://www.notion.so';
    toast('Notion에 비공개 초안으로 저장했습니다');
  } catch (e) { toast(didNotRun(e) ? explain(e, 'Notion').msg : '저장됐는지 확인하지 못했습니다. Notion을 먼저 확인해 주세요'); }
  busy.delete(t.id);
  delete sheet.dataset.ver;
  save('tasks', t).catch(() => {});
}

/* ---------- 내 차례 ---------- */
function asks() {
  const out = [];
  for (const t of data.tasks.values()) for (const list of [opens(t)]) if (list.length) out.push({ name: 'tasks', x: t, at: t.at, list, from: `${data.projects.get(t.project)?.title ?? '프로젝트'} · ${aiOf(t.ai).name}` });
  for (const t of data.turns.values()) for (const [id, a] of Object.entries(t.answers)) { const list = opens({ actions: a.actions }); if (list.length) out.push({ name: 'turns', x: t, at: t.at, list, from: `대화 · ${aiOf(id).name}` }); }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}
function setupMine() {
  main.append(h('section', {}, h('h1', {}, '내 차례'), slot('none', h('p', { class: 'soft' }, '승인을 기다리는 일이 없습니다. AI가 일정, 메일, SNS 글, 개발 작업을 제안하면 여기에 모입니다.'))), slot('cards', h('div', { class: 'cards' })));
}
function drawMine() {
  const list = asks();
  slots.none.hidden = list.length > 0;
  keyed(slots.cards, list.flatMap((g) => g.list.map((a) => ({ key: a.id, ver: ver(g.x), item: { g, a } }))), ({ g, a }) => card(g.name, g.x, a, g.from));
}

/* ---------- 연결 ---------- */
const TOOLS = [
  { id: 'cal', name: 'Google Calendar', what: 'Gemini가 짠 일정을 등록하고, 고를 때만 내 일정을 읽습니다.', test: () => readOnly('Google Calendar', 'list_events', { startTime: local(new Date()), endTime: local(new Date(Date.now() + 864e5)), timeZone: TZ, pageSize: 1 }) },
  { id: 'mail', name: 'Gmail', what: '메일 초안을 저장하고, 고를 때만 받은 메일 목록을 읽습니다.', test: () => readOnly('Gmail', 'search_threads', { query: 'in:inbox newer_than:1d', pageSize: 1 }) },
  { id: 'notion', name: 'Notion', what: '결과 문서와 SNS 글을 보냅니다.', test: () => readOnly('Notion', 'notion-search', { query: '콘텐츠', page_size: 1, max_highlight_length: 0 }) },
];
async function test(id, run) {
  if (ui.testing.has(id)) return;
  ui.testing.add(id);
  draw();
  try { await run(); linked(id, true); } catch (e) { linked(id, false, explain(e, e?.server)); }
  ui.testing.delete(id);
  draw();
}
const testAi = (ai) => test(ai.id, () => ask(ai, [{ role: 'user', content: '연결 확인이다. "연결됐습니다"라고만 답한다.' }]));
const testAll = async () => { for (const ai of ais().filter((a) => a.id !== 'code')) await testAi(ai); for (const t of TOOLS) await test(t.id, t.test); };
const price = (m) => { const n = (x) => `$${+(Number(x) * 1e6).toFixed(2)}`; return m.pricing?.input ? `입력 ${n(m.pricing.input)}, 출력 ${n(m.pricing.output)} / 100만 토큰` : ''; };
const catalog = async (query) => (await readOnly(GATE, 'list_ai_gateway_models', { query, type: 'language', limit: 40 }))?.models ?? [];

function setupLinks() {
  main.append(h('section', { class: 'head' }, h('h1', {}, '연결'), h('p', {}, 'Claude 계정에 이어 둔 커넥터를 그대로 씁니다. 이 화면은 비밀번호나 API 키를 받지 않습니다.'), h('div', { class: 'row' }, btn('모두 확인하기', testAll, 'primary'), h('small', {}, 'Muse와 Gemini에는 아주 짧은 시험 질문을 보냅니다.'))),
    slot('guide', h('section', { class: 'guide' })), h('section', {}, h('h2', {}, 'AI'), slot('ais', h('div', { class: 'links' }))),
    h('section', {}, h('h2', {}, '내 도구'), slot('tools', h('div', { class: 'links' }))),
    h('section', { class: 'stack more' }, h('h2', {}, '다른 AI 더하기'), h('p', {}, 'Vercel AI Gateway에 있는 모델이면 무엇이든 팀에 넣을 수 있습니다.'), findForm(), slot('found', h('div'))),
    h('section', { class: 'stack more' }, h('h2', {}, '보낼 곳'), 
      dest('repo', 'GitHub 저장소', 'Claude Code로 넘길 때 미리 골라 둡니다.', '이름/저장소', (v) => (/^[\w.-]+\/[\w.-]+$/.test(v) ? v : null)),
      dest('notion', 'Notion 콘텐츠 보관함', `SNS 글을 '${NOTION.ready}'로 올릴 데이터 소스 ID입니다. 비우면 버튼이 사라집니다.`, 'collection:// 뒤의 값', (v) => v.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i)?.[0] ?? null)));
}
function dest(name, label, hint, placeholder, read) {
  const el = slot(name, h('input', { name, placeholder }));
  return h('form', { class: 'stack', onsubmit: (e) => {
    e.preventDefault();
    const v = el.value.trim() && read(el.value.trim());
    if (v === null) return toast('모양이 맞지 않습니다. 예시처럼 적어 주세요');
    data.settings[name] = el.dataset.saved = v;
    saveSettings();
    toast('저장했습니다');
    draw();
  } }, h('label', { class: 'field' }, h('span', {}, label), h('small', {}, hint), h('span', { class: 'row' }, el, h('button', {}, '저장'))));
}
function findForm() {
  const box = h('input', { type: 'search', placeholder: '예: gpt, grok, mistral', 'aria-label': '모델 이름' });
  return h('form', { class: 'row', onsubmit: async (e) => {
    e.preventDefault();
    const q = box.value.trim();
    if (!q) return box.focus();
    ui.found = { wait: true };
    draw();
    try { ui.found = { list: (await catalog(q)).slice(0, 12) }; } catch (err) { ui.found = { err: explain(err, GATE).msg }; }
    draw();
  } }, box, h('button', {}, '찾기'));
}
function linkRow(id, name, what, run, more = [], c = {}) {
  const l = data.settings.links?.[id], now = ui.testing.has(id);
  return h('section', { class: 'link', ...c }, h('header', {}, h('h3', {}, name), h('span', { class: now ? '' : l?.ok ? 'good' : l ? 'problem' : '', role: 'status' }, now ? '확인하는 중' : l?.ok ? '연결됨' : l ? '연결 필요' : '아직 확인 안 함')),
    h('p', {}, what), !now && l && !l.ok && h('p', { class: 'problem' }, l.msg), h('div', { class: 'row' }, run && btn('확인하기', run, '', { disabled: now }), more));
}
function drawLinks() {
  const s = data.settings, bad = ais().filter((a) => a.via === 'vercel' && s.links?.[a.id]?.ok === false).map((a) => s.links[a.id]);
  const fix = bad.find((b) => b.fix === 'auth') ? 'auth' : bad.find((b) => b.fix === 'pay') ? 'pay' : '';
  slots.guide.hidden = !fix;
  once('guide', fix + (s.team?.slug ?? ''), () => fix && [h('h2', {}, fix === 'auth' ? 'Muse와 Gemini를 켜는 방법' : 'AI Gateway 크레딧이 필요합니다'),
    fix === 'auth' ? h('ol', {}, h('li', {}, 'Claude 설정의 커넥터에서 Vercel 연결을 끊고 다시 연결합니다. ', link('커넥터 열기', 'https://claude.ai/customize/connectors', '')),
      h('li', {}, `Vercel 허용 화면에서 ${s.team?.name ? `'${s.team.name}' ` : ''}팀을 고르고, AI Gateway 권한이 보이면 켭니다.`), h('li', {}, '여기로 돌아와 확인하기를 누릅니다.'))
      : h('p', {}, 'Vercel의 AI Gateway 화면에서 크레딧과 결제 수단을 확인해 주세요. ', link('AI Gateway 열기', s.team?.slug ? `https://vercel.com/${encodeURIComponent(s.team.slug)}/~/ai-gateway` : 'https://vercel.com/dashboard', '')),
    h('p', { class: 'soft' }, 'Muse와 Gemini를 쓴 만큼 Vercel 팀에 요금이 붙습니다. 짧은 질문 한 번은 보통 1센트가 안 됩니다.')]);
  once('ais', JSON.stringify([ais(), s.links, [...ui.testing], ui.models]), () => ais().map((ai) => (ai.id === 'code'
    ? linkRow('claude', ai.name, '이 화면에서는 시안을 만들고, 저장소를 고치는 일은 Claude Code로 넘깁니다.', null, [link('Claude Code 열기', 'https://claude.ai/code')], paintName(ai))
    : linkRow(ai.id, ai.name, ai.job, () => testAi(ai), ai.via === 'vercel' && [modelPick(ai), ai.custom && twice('빼기', '정말 빼기', () => { s.custom = s.custom.filter((c) => c.id !== ai.id); saveSettings(); draw(); })], paintName(ai)))));
  once('tools', JSON.stringify([s.links, [...ui.testing]]), () => TOOLS.map((t) => linkRow(t.id, t.name, t.what, () => test(t.id, t.test))));
  once('found', JSON.stringify([ui.found, s.custom]), () => ui.found && (ui.found.wait ? h('p', { class: 'soft' }, '찾는 중') : ui.found.err ? h('p', { class: 'problem' }, ui.found.err) : !ui.found.list.length ? h('p', { class: 'soft' }, '맞는 모델이 없습니다.')
    : h('ul', { class: 'projects' }, ui.found.list.map((m) => h('li', { class: 'model' }, h('span', {}, h('b', {}, m.name), h('small', {}, price(m))),
      ais().some((a) => a.model === m.id) ? h('small', {}, '넣음') : btn('넣기', () => { s.custom = [...(s.custom ?? []), { id: `x-${newId()}`, name: m.name, job: '의견과 검토', model: m.id }]; saveSettings(); draw(); }, '', { 'aria-label': `${m.name} 넣기` }))))));
  for (const el of [slots.repo, slots.notion]) {
    const now = s[el.name] ?? '';
    if (el.dataset.saved !== now && document.activeElement !== el) el.value = el.dataset.saved = now;
  }
}
function modelPick(ai) {
  const list = ui.models[ai.id];
  if (!list) return btn(ai.model.split('/').at(-1), async () => {
    try { ui.models[ai.id] = await catalog(ai.find ?? ai.model.split('/')[0]); } catch (e) { toast(explain(e, GATE).msg); }
    draw();
  }, 'plain', { 'aria-label': `${ai.name} 모델 바꾸기. 지금은 ${ai.model}` });
  const all = list.some((m) => m.id === ai.model) ? list : [{ id: ai.model, name: ai.model }, ...list];
  return h('select', { 'aria-label': `${ai.name} 모델`, onchange: (e) => {
    const s = data.settings, custom = s.custom?.find((c) => c.id === ai.id);
    if (custom) custom.model = e.target.value; else s.models = { ...s.models, [ai.id]: e.target.value };
    delete ui.models[ai.id];
    saveSettings();
    draw();
  } }, all.map((m) => h('option', { value: m.id, selected: m.id === ai.model }, [m.name, price(m)].filter(Boolean).join(' · '))));
}

const SETUP = { chat: setupChat, projects: setupProjects, project: setupProject, mine: setupMine, links: setupLinks };
const DRAW = { chat: drawChat, projects: drawProjects, project: drawProject, mine: drawMine, links: drawLinks };

/* ========== 시작 ========== */
async function open() {
  const [d, user] = await Promise.all([use('db'), use('user')]);
  const id = await user?.id();
  if (!d || !id) { loaded = true; notice(window.claude?.use ? '이 화면에는 저장할 수 없습니다. 새로 열면 내용이 사라집니다.' : 'claude.ai에서 열어야 AI와 연결됩니다.'); return draw(); }
  const root = `data/users/${id}`;
  const late = setTimeout(() => notice('저장된 내용을 아직 불러오지 못했습니다.'), 10000);
  const first = await d.doc(`${root}/settings`).get().catch(() => null);
  if (first?.exists) refill(data.settings, { ...first.data(), ...data.settings });
  base = root;
  db = d;
  d.doc(`${root}/settings`).onSnapshot((s) => { if (s.exists && !writing.has(path('settings'))) { refill(data.settings, s.data()); draw(); } }, lost);
  const fresh = (name, remove) => (s) => { if (!s.metadata.fromCache) { loaded ||= name === 'projects'; clearTimeout(late); if ($('#notice').textContent.startsWith('저장된 내용을 아직')) notice(''); } take(name, s, remove); };
  const list = (name) => d.collection(`${root}/lists/${name}`);
  list('turns').orderBy('at', 'desc').limit(40).onSnapshot(fresh('turns'), lost);
  list('projects').orderBy('at', 'desc').limit(60).onSnapshot(fresh('projects', true), lost);
  list('tasks').where('open', '==', true).onSnapshot(fresh('tasks'), lost);
  if (view.startsWith('p-')) watch(view.slice(2));
  draw();
}
function begin(kept) {
  if (kept?.ui) Object.assign(ui, kept.ui, { testing: new Set(), models: {}, found: null });
  addEventListener('hashchange', () => { ui.edit = ''; paint(); main.focus({ preventScroll: true }); });
  setInterval(draw, 60000);
  paint();
  open();
}
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ ui: { chat: ui.chat, draft: ui.draft, goal: ui.goal, pick: ui.pick, crew: ui.crew, data: ui.data, search: ui.search, edit: ui.edit, tab: ui.tab } }));
if (hot?.ready) hot.ready(begin); else begin(hot?.data);
