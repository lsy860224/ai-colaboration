import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { agentsOf } from './agents.ts';
import { ping } from './chat.ts';
import { runClaude } from './claude.ts';
import { Config, FIELDS, type Field } from './config.ts';
import { connectorStatus } from './connector.ts';
import { Hub, UserError } from './hub.ts';
import { refreshToken, whoami } from './meta.ts';

const PUBLIC = join(import.meta.dirname, '..', 'public');
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; media-src https:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const config = new Config();
const hub = new Hub(config);
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4310);
const LOCAL = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
/** 다른 기기에서 열 수 있게 하면 이 열쇠가 있어야 들어온다. */
const KEY = LOCAL ? '' : config.accessKey(() => randomBytes(18).toString('base64url'));

const equal = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** 이 앱은 코드를 돌리고 글을 올릴 수 있으므로, 다른 웹사이트가 브라우저를 시켜 부르지 못하게 막는다. */
function gate(req: IncomingMessage): number {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (LOCAL && !['127.0.0.1', 'localhost', '::1'].includes(host)) return 403;
  if (req.method !== 'GET' && req.headers['x-duet'] !== '1') return 403;
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return 403;
  if (KEY && !equal(req.headers.cookie?.match(/(?:^|; )duet=([^;]+)/)?.[1] ?? '', KEY)) return 401;
  return 0;
}

async function bodyOf(req: IncomingMessage): Promise<Record<string, any>> {
  let text = '';
  for await (const chunk of req) { text += chunk; if (text.length > 1_000_000) throw new UserError('보낸 내용이 너무 큽니다'); }
  try { return text ? JSON.parse(text) : {}; } catch { throw new UserError('읽을 수 없는 내용입니다'); }
}

const publicAgents = () => agentsOf(config).map(({ endpoint, ...a }) => ({ ...a, model: endpoint?.model, custom: config.agents.some((c) => c.id === a.id) }));

function overview() {
  const values = Object.fromEntries(Object.entries(FIELDS).map(([k, f]) => [k, f.secret ? !!config.get(k) : config.get(k)]));
  return {
    projects: [...hub.projects.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((p) => ({
      id: p.id, title: p.title, status: p.status, createdAt: p.createdAt, done: p.tasks.filter((t) => t.status === 'done').length, total: p.tasks.length,
      asking: p.actions.filter((a) => ['proposed', 'unknown', 'failed'].includes(a.status)).length,
    })),
    agents: publicAgents(), values, fromEnv: Object.keys(FIELDS).filter((k) => config.fromEnv(k)), outputDir: config.outputDir,
  };
}

/** '연결 확인'을 누르면 실제로 한 번 불러 본다. */
async function testConnection(name: string): Promise<string> {
  const endpoint = agentsOf(config).find((a) => a.id === name)?.endpoint;
  switch (name) {
    case 'claude': {
      const r = await runClaude(config, { system: '연결 확인용이다.', prompt: '"ok"라고만 답하세요.', timeoutMs: 60_000 });
      return `Claude가 답했습니다: ${r.text.slice(0, 40)}`;
    }
    case 'threads': case 'instagram': return `${await whoami(config, name)} 계정으로 연결됐습니다`;
    case 'calendar.create': case 'gmail.draft': case 'notion.handoff':
      if (await connectorStatus(config, name, true)) return '커넥터를 찾았습니다';
      throw new UserError('커넥터를 찾지 못했습니다. claude.ai 설정 > 커넥터에서 연결하고, 이 컴퓨터의 Claude Code에 같은 계정으로 로그인하세요');
  }
  if (!endpoint) throw new UserError('먼저 키를 넣으세요');
  return `${endpoint.name}이(가) 답했습니다: ${(await ping(endpoint)).slice(0, 40)}`;
}

async function api(req: IncomingMessage, path: string[]): Promise<unknown> {
  const [head, pid, sub, sid, verb] = path;
  const m = req.method;
  if (m === 'GET') {
    if (head === 'overview') return overview();
    if (head === 'projects' && pid) return { ...hub.get(pid), live: hub.isRunning(pid) };
  }
  const b = await bodyOf(req);
  if (head === 'projects' && m === 'POST' && !pid) return { id: (await hub.create(b as Parameters<Hub['create']>[0])).id };
  if (head === 'projects' && pid) {
    if (m === 'DELETE' && !sub) return hub.remove(pid);
    if (m === 'POST' && sub === 'start') return hub.start(pid);
    if (m === 'POST' && sub === 'stop') return hub.stop(pid);
    if (m === 'POST' && sub === 'plan') return hub.plan(pid);
    if (m === 'POST' && sub === 'review') return hub.review(pid);
    if (sub === 'tasks' && sid) {
      if (m === 'DELETE') return hub.removeTask(pid, sid);
      if (m === 'POST' && verb === 'retry') return hub.retry(pid, sid, String(b.note ?? ''));
    }
    if (sub === 'actions' && sid) {
      if (m === 'PUT') return hub.edit(pid, sid, b.payload);
      if (m === 'POST' && verb === 'approve') return void hub.approve(pid, sid, String(b.hash), b.scheduledAt || undefined).catch(console.error);
      if (m === 'POST' && verb === 'reject') return hub.reject(pid, sid);
      if (m === 'POST' && verb === 'manual') return hub.manual(pid, sid, String(b.url ?? '').trim());
      if (m === 'POST' && verb === 'settle') return hub.settle(pid, sid, b.sent === true, b.url);
    }
  }
  if (head === 'settings' && m === 'PUT') {
    if (!(String(b.name) in FIELDS)) throw new UserError('모르는 설정입니다');
    return config.set(b.name as Field, String(b.value ?? '').trim());
  }
  if (head === 'test' && pid && m === 'POST') return { message: await testConnection(pid) };
  if (head === 'agents' && m === 'POST') {
    const name = String(b.name ?? '').trim(), baseUrl = String(b.baseUrl ?? '').trim(), model = String(b.model ?? '').trim();
    if (!name || !model || !String(b.role ?? '').trim()) throw new UserError('이름, 모델, 역할을 모두 적어 주세요');
    if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(baseUrl)) throw new UserError('주소는 https로 시작해야 합니다(내 컴퓨터의 모델은 http://localhost)');
    const aid = `x${randomBytes(3).toString('hex')}`;
    return config.saveAgent({ id: aid, name, role: String(b.role).trim(), baseUrl, model, keyName: `AGENT_KEY_${aid.toUpperCase()}` }, String(b.key ?? '').trim());
  }
  if (head === 'agents' && pid && m === 'DELETE') return config.removeAgent(pid);
  throw new UserError('없는 요청입니다');
}

const listeners = new Set<ServerResponse>();
const send = (event: string, data: unknown) => { for (const r of listeners) r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
hub.on('change', (id) => send('change', { id }));
hub.on('progress', (id, task, text) => send('progress', { id, task, text }));

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const json = (status: number, value: unknown) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value ?? { ok: true }));
  try {
    const given = url.searchParams.get('key');
    if (KEY && given && url.pathname === '/' && equal(given, KEY)) {
      return void res.writeHead(303, { Location: '/', 'Set-Cookie': `duet=${KEY}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` }).end();
    }
    const refused = gate(req);
    if (refused) return void (url.pathname.startsWith('/api/') ? json(refused, { error: '들어올 수 없습니다' })
      : res.writeHead(refused, { 'Content-Type': 'text/plain; charset=utf-8' }).end('들어올 수 없습니다. 앱을 켤 때 나온 주소(?key= 포함)로 여세요.'));

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }).write(': ok\n\n');
      listeners.add(res);
      return void req.on('close', () => listeners.delete(res));
    }
    if (url.pathname.startsWith('/api/')) return void json(200, await api(req, url.pathname.slice(5).split('/').map(decodeURIComponent)));

    const file = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
    const type = TYPES[extname(file)];
    if (!type || file.includes('..')) return void res.writeHead(404).end();
    const data = await readFile(join(PUBLIC, file)).catch(() => null);
    if (!data) return void res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': `${type}${type.startsWith('image/png') ? '' : '; charset=utf-8'}`, 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-cache' }).end(data);
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e instanceof Error ? e.message : e);
    if (!res.headersSent) json(400, { error: (e as Error).message });
  }
});

const daily = () => { for (const s of ['threads', 'instagram'] as const) refreshToken(config, s).catch((e) => console.error(e.message)); };
setInterval(() => hub.tick().catch(console.error), 30_000);
setInterval(() => send('beat', {}), 25_000);
setInterval(daily, 86_400_000);

server.listen(PORT, HOST, () => {
  console.log(`Duet Hub: http://localhost:${PORT}/${KEY ? `?key=${KEY}` : ''}`);
  if (KEY) for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) console.log(`다른 기기에서: http://${i.address}:${PORT}/?key=${KEY}`);
  console.log(`기록 위치: ${config.home}`);
  daily();
  hub.tick().catch(console.error);
});
