import { markdown, diffView } from './text.js';

const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main'), sheet = $('#sheet');

/** 글은 언제나 글자로만 넣는다. AI가 쓴 내용이 화면의 코드가 되지 않는다. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'vars') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`/api/${path}`, { method, headers: { 'x-duet': '1' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

let toastTimer;
function toast(text, bad = false) {
  const el = $('#toast');
  el.textContent = text;
  el.className = bad ? 'on bad' : 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, bad ? 7000 : 3500);
}

/** 누르는 동안 잠가 두 번 눌리지 않게 하고, 잘못되면 이유를 보여 준다. */
function button(label, run, cls = '') {
  const b = h('button', { type: 'button', class: cls }, label);
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await run(b); } catch (e) { toast(e.message, true); } finally { b.disabled = false; }
  });
  return b;
}
function submit(form, run) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = $('button[type=submit]', form);
    b.disabled = true;
    try { await run(Object.fromEntries(new FormData(form))); } catch (x) { toast(x.message, true); } finally { b.disabled = false; }
  });
  return form;
}
const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));

/** 바뀐 것만 다시 그린다. 고치던 글과 스크롤이 날아가지 않게 한다. */
function sync(box, items) {
  const old = new Map([...box.children].map((el) => [el.dataset.key, el]));
  let at = box.firstChild;
  for (const [key, state, build] of items) {
    const sig = JSON.stringify(state);
    let el = old.get(key);
    old.delete(key);
    if (!el || el.dataset.sig !== sig) {
      const next = build();
      next.dataset.key = key;
      next.dataset.sig = sig;
      if (el) { if (at === el) at = next; el.replaceWith(next); }
      el = next;
    }
    if (el === at) at = at.nextSibling;
    else box.insertBefore(el, at);
  }
  for (const el of old.values()) el.remove();
}

const TASK = { waiting: '대기', running: '일하는 중', done: '완료', failed: '실패', stopped: '중지됨' };
const PROJECT = { planning: '계획 세우는 중', planned: '계획 확인 필요', running: '일하는 중', reviewing: 'Duet이 결과를 맞대어 보는 중', idle: '멈춰 있음', failed: '계획 실패' };
const KIND = {
  'threads.post': { name: 'Threads 글', go: '승인하고 올리기', sent: '올렸습니다', schedule: true, open: 'Threads에서 직접 올리기' },
  'instagram.post': { name: 'Instagram 게시물', go: '승인하고 올리기', sent: '올렸습니다', schedule: true },
  'calendar.create': { name: '캘린더 일정', go: '승인하고 등록', sent: '등록했습니다', open: '캘린더에 직접 추가' },
  'gmail.draft': { name: 'Gmail 초안', go: '승인하고 초안 만들기', sent: '초안을 만들었습니다', open: 'Gmail에서 직접 쓰기' },
  'notion.handoff': { name: 'Muse 제작 의뢰', go: '승인하고 Notion에 등록', sent: '의뢰했습니다' },
  'git.push': { name: 'GitHub 푸시', go: '승인하고 푸시', sent: '푸시했습니다' },
};
const OPEN = ['proposed', 'failed', 'unknown'];
const LANES = { claude: 'claude', code: 'code', muse: 'muse', gemini: 'gemini' };
const color = (id) => `var(--${LANES[id] ?? 'other'})`;

let world;
let project;
const editing = new Set();
const agentName = (id) => world.agents.find((a) => a.id === id)?.name ?? '지워진 AI';
const when = (iso) => new Intl.DateTimeFormat('ko', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

// ── 홈 ──────────────────────────────────────────

function projectRow(p) {
  return h('li', {}, h('a', { class: 'project', href: `#/p/${p.id}` },
    h('strong', {}, p.title),
    h('span', { class: 'meta' }, `${when(p.createdAt)} · ${PROJECT[p.status]}${p.total ? ` · ${p.done}/${p.total}` : ''}`),
    p.asking ? h('span', { class: 'mine-tag' }, `승인 ${p.asking}`) : p.status === 'planned' ? h('span', { class: 'mine-tag' }, '계획 확인') : null));
}

function newProjectForm() {
  const form = h('form', { class: 'stack' },
    field('이름', h('input', { name: 'title', required: true, maxlength: '80', autocomplete: 'off', placeholder: '예: 플래너 출시 준비' })),
    field('맡길 일', h('textarea', { name: 'brief', required: true, rows: '7', placeholder: '무엇을, 왜, 언제까지. 하면 안 되는 것도 적어 주세요.\n예: 시장을 조사해 가격을 정하고, 소개 페이지를 고치고, 이번 주에 올릴 Threads 글과 2주 일정을 준비해 줘.' })),
    field('저장소 폴더(선택)', h('input', { name: 'repo', autocomplete: 'off', spellcheck: 'false', placeholder: '/Users/me/code/my-app' }), '이 컴퓨터에 받아 둔 Git 저장소의 위치입니다. 지금 작업 중인 파일은 건드리지 않고 별도 브랜치에서 일합니다.'),
    h('fieldset', { class: 'who' }, h('legend', {}, '함께할 AI'), world.agents.map((a) => h('label', { vars: { '--c': color(a.id) } },
      h('input', { type: 'checkbox', name: `agent:${a.id}`, checked: true }), h('span', {}, h('b', {}, a.name), h('small', {}, standIn(a) ? 'Claude가 대신함' : '연결됨'))))),
    h('button', { type: 'submit', class: 'primary' }, '계획 세우기'));
  return submit(form, async (v) => {
    const agents = Object.keys(v).filter((k) => k.startsWith('agent:')).map((k) => k.slice(6));
    const { id } = await api('projects', 'POST', { title: v.title, brief: v.brief, repo: v.repo, agents });
    location.hash = `#/p/${id}`;
  });
}

function home() {
  const list = world.projects;
  sync(main, [
    ['list', list, () => h('section', { class: list.length ? '' : 'intro' }, h('h1', {}, list.length ? '프로젝트' : '한 번 맡기면 여러 AI가 나눠 일합니다'),
      list.length ? h('ul', { class: 'projects' }, list.map(projectRow))
        : h('p', {}, 'Duet이 일을 나눠 맡기고 결과를 모읍니다. 글을 올리거나 일정을 넣거나 코드를 푸시하는 일은 승인한 뒤에만 합니다.'))],
    ['new', world.agents.map((a) => [a.id, a.name, a.model]), () => h('section', {}, h('h2', {}, '새 프로젝트'), newProjectForm())],
  ]);
  main.className = 'home';
}

// ── 프로젝트 ─────────────────────────────────────

const standIn = (a) => a.needsKey && !a.model;

function depthOf(tasks) {
  const depth = new Map();
  const of = (t) => {
    if (!depth.has(t.id)) { depth.set(t.id, 0); depth.set(t.id, Math.max(-1, ...t.dependsOn.map((d) => tasks.find((x) => x.id === d)).filter(Boolean).map(of)) + 1); }
    return depth.get(t.id);
  };
  tasks.forEach(of);
  return depth;
}

function stop(t, p) {
  const waits = t.dependsOn.map((d) => p.tasks.find((x) => x.id === d)).filter((x) => x && x.status !== 'done').map((x) => x.title);
  const note = t.status === 'running' ? t.progress ?? '시작하는 중' : t.status === 'waiting' && waits.length ? `'${waits.join("', '")}' 다음` : t.status === 'failed' ? t.error : '';
  return h('button', { type: 'button', class: `stop ${t.status}`, 'data-task': t.id, onclick: () => openTask(t.id) },
    h('i', { 'aria-hidden': 'true' }), h('b', {}, t.title), h('span', { class: 'state' }, TASK[t.status]), h('span', { class: 'note' }, note));
}

function board(p) {
  const depth = depthOf(p.tasks), cols = Math.max(...depth.values()) + 1;
  const lanes = [...new Set([...p.agents, ...p.tasks.map((t) => t.agent)])].filter((a) => p.tasks.some((t) => t.agent === a));
  return h('section', { class: 'board', vars: { '--cols': cols } }, h('h2', { class: 'quiet' }, '진행'), lanes.map((a) => {
    const tasks = p.tasks.filter((t) => t.agent === a), ids = new Set(tasks.map((t) => t.id));
    const asking = p.actions.filter((x) => ids.has(x.taskId) && OPEN.includes(x.status));
    const sent = p.actions.filter((x) => ids.has(x.taskId) && x.status === 'done').length;
    return h('section', { class: 'lane', vars: { '--c': color(a) } },
      h('h3', {}, agentName(a), tasks.some((t) => t.substitute) ? h('small', {}, 'Claude가 대신함') : null),
      Array.from({ length: cols }, (_, i) => h('div', { class: 'cell' }, tasks.filter((t) => depth.get(t.id) === i).map((t) => stop(t, p)))),
      h('div', { class: 'end' }, asking.length ? h('button', { type: 'button', class: 'mine-tag', onclick: () => $(`[data-key="a-${asking[0].id}"]`)?.scrollIntoView({ block: 'start' }) }, `승인 ${asking.length}`) : sent ? h('span', { class: 'sent' }, `${sent}건 나감`) : null));
  }));
}

const copy = async (text) => { await navigator.clipboard.writeText(text); toast('복사했습니다'); };
const local = (s) => (s.length === 16 ? `${s}:00` : s).replace(/[-:]/g, '');
const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 토큰이나 커넥터가 없어도 쓸 수 있게, 내용을 채운 채로 그 서비스를 연다. */
function openLink(a) {
  const q = (base, params) => `${base}${base.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;
  const p = a.payload;
  if (a.kind === 'threads.post' && !p.media.length) return q('https://www.threads.com/intent/post', { text: p.text });
  if (a.kind === 'calendar.create') return q('https://calendar.google.com/calendar/render?action=TEMPLATE', { text: p.title, dates: `${local(p.start)}/${local(p.end)}`, details: p.description, ctz: p.timeZone });
  if (a.kind === 'gmail.draft') return q('https://mail.google.com/mail/?view=cm&fs=1', { to: p.to.join(','), su: p.subject, body: p.body });
  return null;
}

function dayText(p) {
  const f = (s, o) => new Intl.DateTimeFormat('ko', { timeZone: 'UTC', ...o }).format(new Date(`${s.length === 10 ? `${s}T00:00` : s.slice(0, 16)}Z`));
  const day = { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' };
  if (p.allDay) { const last = shiftDay(p.end, -1); return last === p.start ? `${f(p.start, day)} 종일` : `${f(p.start, day)} ~ ${f(last, day)}`; }
  const time = { hour: 'numeric', minute: '2-digit' };
  return p.start.slice(0, 10) === p.end.slice(0, 10) ? `${f(p.start, day)} ${f(p.start, time)} ~ ${f(p.end, time)}` : `${f(p.start, { ...day, ...time })} ~ ${f(p.end, { ...day, ...time })}`;
}

const mediaView = (media) => media.length ? h('div', { class: 'media' }, media.map((m) => m.type === 'IMAGE' ? h('img', { src: m.url, alt: '올릴 사진', loading: 'lazy' }) : h('video', { src: m.url, controls: true, preload: 'metadata' }))) : null;

/** 실제로 나갈 내용을 빠짐없이 보여 준다. 여기 보이지 않는 것은 승인한 것이 아니다. */
function preview(a, task) {
  const p = a.payload;
  switch (a.kind) {
    case 'threads.post': return h('div', { class: 'post' }, h('p', { class: 'body' }, p.text), mediaView(p.media), h('small', {}, `${[...p.text].length}자`));
    case 'instagram.post': return h('div', { class: 'post' }, mediaView(p.media), h('p', { class: 'body' }, p.caption), h('small', {}, { FEED: '피드', REELS: '릴스', STORIES: '스토리' }[p.format]));
    case 'calendar.create': return h('div', { class: 'post' }, h('p', { class: 'lead' }, p.title), h('p', {}, dayText(p)), p.description && h('p', { class: 'body' }, p.description), h('small', {}, p.timeZone));
    case 'gmail.draft': return h('div', { class: 'post' }, h('p', {}, `받는 사람: ${p.to.join(', ') || '비어 있음'}`), h('p', { class: 'lead' }, p.subject), h('p', { class: 'body' }, p.body));
    case 'notion.handoff': return h('div', { class: 'post' }, h('p', { class: 'lead' }, p.title), h('p', {}, [p.format, p.date].filter(Boolean).join(' · ')), h('p', { class: 'body' }, p.brief));
    case 'git.push': {
      const files = [...(task?.diff ?? '').matchAll(/^diff --git a\/.* b\/(.+)$/gm)].map((m) => m[1]);
      return h('div', { class: 'post' }, h('p', {}, '새 브랜치 ', h('code', {}, p.branch), '를 GitHub에 올립니다. 기본 브랜치에 합치지는 않습니다.'),
        h('ul', { class: 'files' }, files.map((f) => h('li', {}, h('code', {}, f)))), h('small', {}, `커밋 ${p.commit.slice(0, 10)} · ${p.repo}`));
    }
  }
}

function editor(a, done) {
  const p = a.payload;
  const input = (name, value, props = {}) => h('input', { name, value, ...props });
  const area = (name, value, rows = 8) => { const t = h('textarea', { name, rows: String(rows), required: true }); t.value = value; return t; };
  const urls = () => { const t = h('textarea', { name: 'media', rows: '2', spellcheck: 'false' }); t.value = p.media.map((m) => m.url).join('\n'); return t; };
  const media = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean).map((url) => ({ url, type: /\.(mp4|mov)(\?|$)/i.test(url) || p.media.find((m) => m.url === url)?.type === 'VIDEO' ? 'VIDEO' : 'IMAGE' }));
  const pick = (name, value, options) => h('select', { name }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
  let fields, read;
  switch (a.kind) {
    case 'threads.post':
      fields = [field('글', area('text', p.text)), field('사진·영상 주소', urls(), '한 줄에 하나씩. 누구나 열 수 있는 https 주소여야 합니다.')];
      read = (v) => ({ text: v.text, media: media(v.media) }); break;
    case 'instagram.post':
      fields = [field('캡션', area('caption', p.caption)), field('형식', pick('format', p.format, [['FEED', '피드'], ['REELS', '릴스'], ['STORIES', '스토리']])), field('사진·영상 주소', urls(), '한 줄에 하나씩. 사진은 JPEG만 올라갑니다.')];
      read = (v) => ({ caption: v.caption, format: v.format, media: media(v.media) }); break;
    case 'calendar.create': {
      const type = p.allDay ? 'date' : 'datetime-local';
      fields = [field('제목', input('title', p.title, { required: true })), h('div', { class: 'pair' }, field('시작', input('start', p.start.slice(0, 16), { type, required: true })), field(p.allDay ? '마지막 날' : '끝', input('end', p.allDay ? shiftDay(p.end, -1) : p.end.slice(0, 16), { type, required: true }))), field('설명', area('description', p.description, 5))];
      fields[2].querySelector('textarea').required = false;
      read = (v) => ({ ...p, title: v.title, start: v.start, end: p.allDay ? shiftDay(v.end, 1) : v.end, description: v.description }); break;
    }
    case 'gmail.draft':
      fields = [field('받는 사람', input('to', p.to.join(', '))), field('제목', input('subject', p.subject, { required: true })), field('본문', area('body', p.body, 10))];
      read = (v) => ({ to: v.to.split(',').map((s) => s.trim()).filter(Boolean), subject: v.subject, body: v.body }); break;
    case 'notion.handoff':
      fields = [field('제목', input('title', p.title, { required: true })), h('div', { class: 'pair' }, field('형식', pick('format', p.format, ['릴스', '캐러셀', '피드', '스토리', 'Threads'].map((x) => [x, x]))), field('게시일', input('date', p.date, { type: 'date' }))), field('의뢰 내용', area('brief', p.brief, 10))];
      read = (v) => ({ title: v.title, format: v.format, date: v.date, brief: v.brief }); break;
  }
  return submit(h('form', { class: 'stack' }, fields, h('div', { class: 'row' }, h('button', { type: 'submit', class: 'primary' }, '저장'), button('취소', done))), async (v) => {
    await api(`projects/${project.id}/actions/${a.id}`, 'PUT', { payload: read(v) });
    done();
  });
}

const warnings = (a, p) => (p.review?.conflicts ?? []).filter((c) => c.actions.includes(a.id)).map((c) => c.text);

function actionCard(a, p) {
  const kind = KIND[a.kind], task = p.tasks.find((t) => t.id === a.taskId), base = `projects/${p.id}/actions/${a.id}`;
  const redraw = (on) => { if (on) editing.add(a.id); else editing.delete(a.id); showProject(project); };
  const card = h('article', { class: `ask ${a.status}`, vars: { '--c': color(task?.agent) } },
    h('header', {}, h('h3', {}, kind.name), h('small', {}, task ? `${agentName(task.agent)}${task.substitute ? '(Claude가 대신함)' : ''} · ${task.title}` : '')));
  if (editing.has(a.id)) { card.append(editor(a, () => redraw(false))); return card; }
  card.append(preview(a, task));
  const warned = warnings(a, p);
  if (warned.length) {
    const mine = new Set(p.actions.filter((x) => x.taskId === a.taskId).map((x) => x.id));
    const notes = p.review.conflicts.filter((c) => c.actions.some((x) => mine.has(x))).map((c) => c.text).join('\n');
    card.append(h('div', { class: 'warned' }, h('b', {}, 'Duet이 짚은 점'), warned.map((w) => h('p', {}, w)),
      p.live ? null : button(`${agentName(task.agent)}에게 고쳐 달라고 하기`, () => api(`projects/${p.id}/tasks/${task.id}/retry`, 'POST', { note: notes }))));
  }
  if (a.error) card.append(h('p', { class: 'problem' }, a.error));

  if (a.status === 'running') card.append(h('p', { class: 'state' }, '내보내는 중입니다'));
  else if (a.status === 'scheduled') {
    card.append(h('p', { class: 'state' }, `${when(a.scheduledAt)}에 올립니다. 그때 앱이 켜져 있어야 합니다.`), h('div', { class: 'row' }, button('예약 취소', () => api(`${base}/reject`, 'POST'))));
  } else if (a.status === 'unknown') {
    const url = h('input', { type: 'url', placeholder: '주소(선택)', 'aria-label': '올라간 곳의 주소' });
    card.append(h('p', {}, '두 번 나가지 않도록 멈춰 두었습니다. 그 서비스를 직접 열어 보고 알려 주세요.'), url,
      h('div', { class: 'row' }, button('나가 있음', () => api(`${base}/settle`, 'POST', { sent: true, url: url.value }), 'primary'), button('나가지 않음', () => api(`${base}/settle`, 'POST', { sent: false }))));
  } else {
    const approve = (scheduledAt) => api(`${base}/approve`, 'POST', { hash: a.hash, scheduledAt });
    const off = blocked(a.kind);
    const row = h('div', { class: 'row' }, off ? null : button(kind.go, () => approve(), 'mine'));
    if (off) card.append(h('p', { class: 'hint' }, off, ' ', h('a', { href: '#/connect' }, '연결하기')));
    const link = openLink(a);
    if (link) row.append(h('a', { class: `button${off ? ' mine' : ''}`, href: link, target: '_blank', rel: 'noopener' }, kind.open));
    else if (off) row.append(button('내용 복사', () => copy(a.payload.caption ?? a.payload.text ?? a.payload.brief), 'mine'));
    if (kind.schedule && !off) row.append(button('예약', () => {
      const at = h('input', { type: 'datetime-local', 'aria-label': '올릴 시각', required: true });
      const form = submit(h('form', { class: 'row' }, at, h('button', { type: 'submit', class: 'primary' }, '승인하고 예약')), () => approve(new Date(at.value).toISOString()));
      row.replaceWith(form);
      at.focus();
    }));
    if (a.kind === 'git.push') row.append(button('바뀐 코드 보기', () => openTask(a.taskId, true)));
    else row.append(button('고치기', () => redraw(true)));
    if (link || off) row.append(button('직접 했음', () => {
      const url = h('input', { type: 'url', placeholder: '주소(선택)', 'aria-label': '올리거나 등록한 곳의 주소' });
      row.replaceWith(submit(h('form', { class: 'row' }, url, h('button', { type: 'submit', class: 'primary' }, '끝낸 일로 적기')), () => api(`${base}/manual`, 'POST', { url: url.value })));
      url.focus();
    }));
    if (a.kind !== 'git.push' && task?.document) row.append(button('근거 보기', () => openTask(a.taskId), 'plain'));
    row.append(button('쓰지 않기', () => api(`${base}/reject`, 'POST'), 'plain'));
    card.append(row);
  }
  return card;
}

/** 토큰이 있어야 하는 채널만 미리 막는다. 커넥터는 눌러 봐야 알 수 있어 막지 않는다. */
function blocked(kind) {
  if (kind === 'threads.post' && !world.values.THREADS_ACCESS_TOKEN) return 'Threads가 아직 연결되지 않아 앱이 대신 올릴 수는 없습니다.';
  if (kind === 'instagram.post' && !world.values.INSTAGRAM_ACCESS_TOKEN) return 'Instagram이 아직 연결되지 않아 앱이 대신 올릴 수는 없습니다.';
  return '';
}

function sentList(p) {
  const out = p.actions.filter((a) => a.status === 'done');
  return h('section', {}, h('h2', {}, '내보낸 것'), h('ul', { class: 'sent-list' }, out.map((a) => h('li', {},
    h('b', {}, KIND[a.kind].name), ' ', (a.payload.title ?? a.payload.subject ?? a.payload.branch ?? a.payload.text ?? a.payload.caption).split('\n')[0].slice(0, 60),
    h('small', {}, [when(a.doneAt), a.note, a.externalId && !a.url ? a.externalId : null].filter(Boolean).join(' · ')), a.url ? h('a', { href: /^https:/.test(a.url) ? a.url : null, target: '_blank', rel: 'noopener' }, '열기') : null))));
}

function headOf(p) {
  const started = p.tasks.some((t) => t.status !== 'waiting');
  const base = `projects/${p.id}`;
  const act = h('div', { class: 'row' });
  if (p.live) act.append(button('중지', () => api(`${base}/stop`, 'POST')));
  else {
    const left = p.tasks.some((t) => ['waiting', 'stopped'].includes(t.status));
    const stuck = p.tasks.some((t) => t.status === 'failed');
    if (left && !(started && stuck)) act.append(button(started ? '이어서 하기' : '이 계획으로 시작', () => api(`${base}/start`, 'POST'), 'mine'));
    const failed = p.tasks.find((t) => t.status === 'failed');
    if (failed) act.append(button('실패한 일 다시 하기', () => api(`${base}/tasks/${failed.id}/retry`, 'POST', {}), 'mine'));
    if (p.tasks.length > 1 && !p.review && p.tasks.every((t) => t.status === 'done')) act.append(button('결과 맞대어 보기', () => api(`${base}/review`, 'POST'), 'primary'));
    if (!started) act.append(button('계획 다시 세우기', () => api(`${base}/plan`, 'POST')));
    act.append(button('지우기', async (b) => {
      if (b.textContent !== '정말 지우기') { b.textContent = '정말 지우기'; setTimeout(() => { b.textContent = '지우기'; }, 4000); return; }
      await api(base, 'DELETE');
      location.hash = '#/';
    }, 'plain'));
  }
  return h('section', { class: 'head' }, h('h1', {}, p.title),
    h('p', { class: `status ${p.status}` }, PROJECT[p.status === 'idle' && p.tasks.every((t) => t.status === 'done') ? 'idle' : p.status].replace('멈춰 있음', p.tasks.every((t) => t.status === 'done') ? '맡은 일을 마침' : '멈춰 있음')),
    p.status === 'planning' ? h('p', { class: 'note', 'data-task': 'plan' }, h('span', { class: 'note' }, '의뢰 내용을 읽고 있습니다. 1~3분 걸립니다.')) : null,
    p.status === 'reviewing' ? h('p', { 'data-task': 'review' }, h('span', { class: 'note' })) : null,
    p.goal && h('p', { class: 'goal' }, p.goal), p.error && h('p', { class: 'problem' }, p.error), act);
}

function reviewView(r) {
  const loose = r.conflicts.filter((c) => !c.actions.length), onCards = r.conflicts.length - loose.length;
  return h('section', { class: 'review' }, h('h2', {}, 'Duet의 정리'), h('p', {}, r.overview),
    onCards ? h('p', {}, `결과가 서로 어긋난 점 ${onCards}개는 아래 승인 카드에 적었습니다.`) : null,
    loose.length ? [h('h3', {}, '서로 어긋난 점'), h('ul', {}, loose.map((c) => h('li', {}, c.text)))] : null,
    r.decisions.length ? [h('h3', {}, '내가 정할 것'), h('ol', {}, r.decisions.map((d) => h('li', {}, d)))] : null);
}

const strip = ({ progress, ...t }) => t;
function showProject(p) {
  project = p;
  const asks = p.actions.filter((a) => [...OPEN, 'scheduled', 'running'].includes(a.status));
  const cost = (p.planCostUsd ?? 0) + (p.reviewCostUsd ?? 0) + p.tasks.reduce((n, t) => n + (t.costUsd ?? 0), 0);
  const items = [['head', [p.title, p.status, p.live, p.goal, p.error, p.tasks.map((t) => t.status)], () => headOf(p)]];
  if (p.tasks.length) items.push(['board', [p.tasks.map(strip).map((t) => [t.id, t.status, t.title, t.error, t.substitute, t.dependsOn]), p.actions.map((a) => a.status)], () => board(p)]);
  if (p.review) items.push(['review', p.review, () => reviewView(p.review)]);
  const open = asks.filter((a) => OPEN.includes(a.status)).length;
  if (asks.length) items.push(['asks-title', open, () => h('h2', { class: 'asks-title' }, open ? `내 차례 ${open}건` : '나가기를 기다리는 것')]);
  for (const a of asks) items.push([`a-${a.id}`, [editing.has(a.id) ? 'editing' : a, world.values, p.tasks.find((t) => t.id === a.taskId)?.status, warnings(a, p), p.live], () => actionCard(a, p)]);
  if (p.actions.some((a) => a.status === 'done')) items.push(['sent', p.actions.filter((a) => a.status === 'done'), () => sentList(p)]);
  items.push(['more', [p.log.length, cost], () => {
    const open = $('[data-key=more] details')?.open;
    return h('section', {}, h('details', { open }, h('summary', {}, '의뢰 내용과 기록'), h('p', { class: 'body' }, p.brief), p.repo && h('p', {}, h('code', {}, p.repo)),
      cost ? h('p', {}, h('small', {}, `Claude 사용량을 API 요금으로 바꾸면 $${cost.toFixed(2)}입니다. 구독으로 로그인했다면 구독 한도에서 씁니다.`)) : null,
      h('ol', { class: 'log' }, [...p.log].reverse().map((l) => h('li', { class: l.tone }, h('time', { datetime: l.at }, when(l.at)), ' ', l.text)))));
  }]);
  sync(main, items);
  main.className = 'project-page';
}

function openTask(tid, diffFirst = false) {
  const p = project, t = p.tasks.find((x) => x.id === tid);
  if (!t) return;
  const base = `projects/${p.id}/tasks/${t.id}`;
  const doc = t.document ? h('section', { class: 'doc' }, markdown(t.document)) : null;
  const diff = t.diff ? h('details', { open: diffFirst }, h('summary', {}, '바뀐 코드'), diffView(t.diff)) : null;
  const retry = !p.live && t.status !== 'waiting' && p.status !== 'planned' ? submit(h('form', { class: 'stack' },
    field('다시 시키기', h('textarea', { name: 'note', rows: '3', placeholder: '무엇을 고치면 좋을지 적어 주세요. 비워 두면 그대로 다시 합니다.' }), p.tasks.some((x) => x.dependsOn.includes(t.id)) ? '이 결과를 쓰는 다음 일도 함께 다시 합니다.' : null),
    h('button', { type: 'submit' }, '다시 시키기')), async (v) => { await api(`${base}/retry`, 'POST', v); sheet.close(); }) : null;
  sheet.replaceChildren(h('div', { class: 'sheet-in' },
    h('header', { vars: { '--c': color(t.agent) } }, h('div', {}, h('small', {}, `${agentName(t.agent)}${t.substitute ? '(Claude가 대신함)' : ''} · ${TASK[t.status]}`), h('h2', { id: 'sheet-title' }, t.title)), button('닫기', () => sheet.close())),
    t.error && h('p', { class: 'problem' }, t.error),
    diffFirst ? diff : null, doc, diffFirst ? null : diff,
    doc ? h('div', { class: 'row' }, button('문서 복사', () => copy(t.document)), t.file ? h('small', {}, `저장한 곳: ${t.file}`) : null) : null,
    h('details', { open: !doc }, h('summary', {}, '맡긴 내용'), h('p', { class: 'body' }, t.instructions), t.redo && h('p', { class: 'body' }, `고쳐 달라고 한 점\n${t.redo.notes.join('\n')}`)),
    p.status === 'planned' ? h('div', { class: 'row' }, button('계획에서 빼기', async () => { await api(base, 'DELETE'); sheet.close(); })) : null,
    retry));
  sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

// ── 연결 ────────────────────────────────────────

const setting = (name, value) => api('settings', 'PUT', { name, value });
async function reload() { world = await api('overview'); route(); }

function keyForm(name, label, hint) {
  const has = world.values[name], env = world.fromEnv.includes(name);
  if (env) return h('p', { class: 'hint' }, `${label}: 환경 변수 ${name}에서 읽습니다.`);
  const form = submit(h('form', { class: 'key' }, field(label, h('input', { name: 'value', type: 'password', autocomplete: 'off', required: true, placeholder: has ? '넣어 둔 값이 있습니다' : '' }), hint), h('button', { type: 'submit' }, has ? '바꾸기' : '저장')),
    async (v) => { await setting(name, v.value); toast('이 컴퓨터에 저장했습니다'); await reload(); });
  if (has) form.append(button('지우기', async () => { await setting(name, ''); await reload(); }, 'plain'));
  return form;
}
function textForm(name, label, hint, placeholder = '') {
  return submit(h('form', { class: 'key' }, field(label, h('input', { name: 'value', value: world.values[name], placeholder, autocomplete: 'off', spellcheck: 'false', disabled: world.fromEnv.includes(name) }), hint), h('button', { type: 'submit' }, '저장')),
    async (v) => { await setting(name, v.value ?? ''); toast('저장했습니다'); await reload(); });
}
function link(id, name, state, on, text, ...more) {
  const result = h('p', { class: 'result', role: 'status' });
  const test = (label, target) => button(label, async (b) => {
    result.className = 'result'; result.textContent = '확인하는 중입니다';
    try { result.textContent = (await api(`test/${target}`, 'POST')).message; result.classList.add('good'); } catch (e) { result.textContent = e.message; result.classList.add('bad'); }
  });
  return h('article', { class: 'link', vars: { '--c': color(id) } }, h('header', {}, h('h3', {}, name), h('span', { class: on ? 'on' : 'off' }, state)), h('p', {}, text), more.map((m) => (typeof m === 'function' ? m(test) : m)), result);
}
const steps = (title, list) => h('details', {}, h('summary', {}, title), h('ol', {}, list.map((s) => h('li', {}, s))));

function connect() {
  const v = world.values, custom = world.agents.filter((a) => a.custom);
  const connector = (id, name, kind, text, ...more) => link(id, name, '확인 필요', false, text, (test) => test('연결 확인', kind), ...more);
  main.className = 'connect';
  sync(main, [['connect', [v, world.agents, world.fromEnv], () => h('div', {}, h('h1', {}, '연결'),
    h('section', {}, h('h2', {}, 'AI'), h('div', { class: 'links' },
      link('claude', 'Claude · Claude Code', '이 컴퓨터의 로그인 사용', true, '계획(Duet 역할), 조사와 문서, 개발을 맡습니다. 이 컴퓨터의 Claude Code에 로그인되어 있으면 키가 필요 없습니다.', (test) => test('연결 확인', 'claude')),
      link('muse', 'Meta Muse', v.META_MODEL_API_KEY ? '연결됨' : 'Claude가 대신함', v.META_MODEL_API_KEY, 'Meta 플랫폼에 올릴 글을 씁니다. 사진과 영상은 Notion으로 Muse 앱에 의뢰합니다.', keyForm('META_MODEL_API_KEY', 'Meta Model API 키', 'dev.meta.ai에서 받습니다. 미국 개발자부터 열려 한국에서는 받지 못할 수 있습니다.'), v.META_MODEL_API_KEY && ((test) => test('연결 확인', 'muse'))),
      link('gemini', 'Gemini', v.GEMINI_API_KEY ? '연결됨' : 'Claude가 대신함', v.GEMINI_API_KEY, '일정과 메일을 준비합니다. 등록은 아래 Google 커넥터가 합니다.', keyForm('GEMINI_API_KEY', 'Gemini API 키', 'aistudio.google.com/apikey에서 받습니다.'), v.GEMINI_API_KEY && ((test) => test('연결 확인', 'gemini'))),
      custom.map((a) => link(a.id, a.name, '연결됨', true, a.role, (test) => test('연결 확인', a.id), button('지우기', async () => { await api(`agents/${a.id}`, 'DELETE'); await reload(); }, 'plain')))),
      h('details', { class: 'add' }, h('summary', {}, '다른 AI 추가'), submit(h('form', { class: 'stack' },
        field('이름', h('input', { name: 'name', required: true, placeholder: '예: GPT 교정 담당' })),
        field('주소', h('input', { name: 'baseUrl', required: true, spellcheck: 'false', placeholder: 'https://api.openai.com/v1' }), 'OpenAI 호환 주소면 됩니다. OpenAI, Perplexity, Mistral, DeepSeek, OpenRouter, 내 컴퓨터의 Ollama가 여기에 해당합니다.'),
        field('모델', h('input', { name: 'model', required: true, spellcheck: 'false' })),
        field('키', h('input', { name: 'key', type: 'password', autocomplete: 'off' }), '내 컴퓨터의 모델이면 비워 두세요.'),
        field('맡길 역할', h('textarea', { name: 'role', required: true, rows: '3', placeholder: '예: 완성된 글의 맞춤법과 어색한 표현을 고친다.' })),
        h('button', { type: 'submit', class: 'primary' }, '추가')), async (x) => { await api('agents', 'POST', x); toast('추가했습니다'); await reload(); }))),
    h('section', {}, h('h2', {}, '채널'), h('div', { class: 'links' },
      link('muse', 'Threads', v.THREADS_ACCESS_TOKEN ? '토큰 있음' : '직접 올리기만 가능', v.THREADS_ACCESS_TOKEN, '승인한 글을 바로 올리거나 예약합니다.', keyForm('THREADS_ACCESS_TOKEN', 'Threads 토큰', '60일짜리 토큰을 넣으면 앱이 일주일마다 새로 바꿉니다.'),
        steps('토큰 받는 법', ['developers.facebook.com에서 앱을 만들고 사용 사례로 Threads API를 고릅니다.', '권한 threads_basic과 threads_content_publish를 추가합니다.', '앱 역할에서 내 계정을 Threads 테스터로 넣고, Threads 설정의 웹사이트 권한에서 수락합니다.', 'Threads API 설정 화면의 사용자 토큰 생성기에서 토큰을 만들어 위에 넣습니다.']), v.THREADS_ACCESS_TOKEN && ((test) => test('연결 확인', 'threads'))),
      link('muse', 'Instagram', v.INSTAGRAM_ACCESS_TOKEN ? '토큰 있음' : '연결 안 됨', v.INSTAGRAM_ACCESS_TOKEN, '프로페셔널 계정에 피드, 캐러셀, 릴스, 스토리를 올립니다. 파일은 누구나 열 수 있는 주소에 있어야 합니다.', keyForm('INSTAGRAM_ACCESS_TOKEN', 'Instagram 토큰', '권한은 instagram_business_basic과 instagram_business_content_publish입니다.'), v.INSTAGRAM_ACCESS_TOKEN && ((test) => test('연결 확인', 'instagram'))),
      connector('gemini', 'Google 캘린더', 'calendar.create', '승인한 일정을 등록합니다. claude.ai에 연결한 커넥터를 그대로 씁니다.'),
      connector('gemini', 'Gmail', 'gmail.draft', '초안만 만들고 보내지는 않습니다. claude.ai에 연결한 커넥터를 그대로 씁니다.'),
      connector('muse', 'Notion → Muse 앱', 'notion.handoff', '사진·영상 제작 의뢰를 Notion 데이터베이스에 올립니다. Muse 앱이 같은 데이터베이스를 읽습니다.', textForm('NOTION_PIPELINE_URL', '콘텐츠 데이터베이스 주소', null, 'https://app.notion.com/p/…'))),
      steps('커넥터를 찾지 못한다면', ['claude.ai 설정의 커넥터에서 Google Calendar, Gmail, Notion을 연결합니다.', '이 컴퓨터의 터미널에서 claude를 열고 /login으로 같은 claude.ai 계정에 로그인합니다. API 키로 로그인하면 커넥터가 따라오지 않습니다.', 'claude mcp list에서 커넥터가 보이는지 확인합니다.'])),
    h('section', {}, h('h2', {}, '설정'), h('div', { class: 'stack' },
      textForm('OUTPUT_DIR', '문서를 저장할 폴더', `Markdown으로 저장합니다. Obsidian 볼트 안의 폴더를 넣으면 노트로 바로 보입니다. 지금: ${world.outputDir}`, '/Users/me/Obsidian/Duet'),
      textForm('TIME_ZONE', '시간대'), textForm('CLAUDE_MODEL', 'Claude 모델', '비워 두면 Claude Code의 기본 모델을 씁니다.'), textForm('GEMINI_MODEL', 'Gemini 모델'), textForm('META_MODEL', 'Muse 모델'))),
  )]]);
}

// ── 화면 전환과 실시간 갱신 ─────────────────────────

let turn = 0;
async function route(fresh = false) {
  const mine = ++turn, [, page, id] = location.hash.split('/');
  try {
    const p = page === 'p' ? await api(`projects/${id}`) : null;
    if (mine !== turn) return;
    if (fresh) { main.replaceChildren(); editing.clear(); if (sheet.open) sheet.close(); scrollTo(0, 0); }
    for (const a of document.querySelectorAll('[data-nav]')) a.toggleAttribute('aria-current', a.dataset.nav === (page === 'connect' ? 'connect' : 'home'));
    const waiting = world.projects.reduce((n, x) => n + x.asking, 0);
    document.title = `${waiting ? `(${waiting}) ` : ''}${p?.title ?? (page === 'connect' ? '연결' : 'Duet Hub')}`;
    if (p) showProject(p); else { project = undefined; if (page === 'connect') connect(); else home(); }
  } catch (e) {
    if (mine === turn) main.replaceChildren(h('section', {}, h('h1', {}, '열지 못했습니다'), h('p', {}, e.message), h('a', { href: '#/' }, '프로젝트 목록으로')));
  }
}

let pending;
const refresh = () => { clearTimeout(pending); pending = setTimeout(() => reload().catch(() => {}), 120); };
const events = new EventSource('/api/events');
events.addEventListener('change', refresh);
events.addEventListener('progress', (e) => {
  const { id, task, text } = JSON.parse(e.data);
  if (project?.id !== id) return;
  const t = project.tasks.find((x) => x.id === task);
  if (t) t.progress = text;
  const note = $(`[data-task="${task}"] .note`, main);
  if (note) note.textContent = text;
});
events.onerror = () => { $('#offline').hidden = false; };
events.onopen = () => { if (!$('#offline').hidden) { $('#offline').hidden = true; refresh(); } };

addEventListener('hashchange', () => { route(true); main.focus({ preventScroll: true }); });
reload().catch((e) => main.replaceChildren(h('p', {}, e.message)));
