import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config } from '../src/config.ts';
import type { Hub } from '../src/hub.ts';

export function setup() {
  const home = mkdtempSync(join(tmpdir(), 'duet-'));
  process.env.CLAUDE_BIN = join(import.meta.dirname, 'fake-claude.mjs');
  process.env.FAKE_LOG = join(home, 'fake.log');
  process.env.FAKE_MODE = '';
  process.env.DUET_POLL_MS = '1';
  writeFileSync(process.env.FAKE_LOG, '');
  return { home, config: new Config(home), calls: () => readFileSync(join(home, 'fake.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}

export async function until(ok: () => boolean, what = '조건') {
  for (let i = 0; i < 1000; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`시간 초과: ${what}`);
}

export async function planned(hub: Hub, extra: { repo?: string; agents?: string[] } = {}) {
  const p = await hub.create({ title: '시험', brief: '알려 줘', agents: ['claude', 'muse', 'code'], ...extra });
  await until(() => p.status !== 'planning', '계획');
  return p;
}

export async function finished(hub: Hub, extra = {}) {
  const p = await planned(hub, extra);
  hub.start(p.id);
  await until(() => p.status === 'idle', '실행');
  return p;
}

/** Threads·Instagram 서버를 흉내 낸다. 받은 요청을 모두 적어 둔다. */
export async function graph(onPublish: (res: import('node:http').ServerResponse) => boolean = () => false) {
  const seen: { method: string; path: string; params: Record<string, string> }[] = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const url = new URL(req.url!, 'http://x');
    const params = Object.fromEntries(new URLSearchParams(req.method === 'POST' ? body : url.search));
    seen.push({ method: req.method!, path: url.pathname, params });
    const reply = (v: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
    if (params.access_token === 'bad') return reply({ error: { message: 'Invalid token', code: 190 } }, 400);
    if (/publish$/.test(url.pathname)) { if (onPublish(res)) return; return reply({ id: `post${++n}` }); }
    if (req.method === 'POST') return reply({ id: `box${++n}` });
    if (url.pathname.endsWith('refresh_access_token')) return reply({ access_token: 'new-token', expires_in: 5184000 });
    if (params.fields?.startsWith('permalink')) return reply({ permalink: `https://example.com/${url.pathname.split('/').at(-1)}` });
    if (params.fields?.startsWith('status')) return reply(seen.filter((s) => s.path === url.pathname).length < 2 ? { status: 'IN_PROGRESS', status_code: 'IN_PROGRESS' } : { status: 'FINISHED', status_code: 'FINISHED' });
    return reply({ id: '1', username: 'tester' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.THREADS_API_BASE = `${base}/v1.0`;
  process.env.INSTAGRAM_API_BASE = base;
  return { seen, published: () => seen.filter((s) => /publish$/.test(s.path)).length, close: () => { server.closeAllConnections(); server.close(); } };
}
