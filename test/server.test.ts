import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setup } from './helpers.ts';

const children: ChildProcess[] = [];
after(() => { for (const c of children) c.kill(); });

async function boot(env: Record<string, string>, port: number) {
  const { home } = setup();
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'server.ts')], { env: { ...process.env, DUET_HOME: home, PORT: String(port), ...env } });
  children.push(child);
  let text = '';
  await new Promise<void>((r) => child.stdout.on('data', (d) => { text += d; if (text.includes('기록 위치')) r(); }));
  return text;
}
const call = (port: number, path: string, method = 'GET', headers: Record<string, string> = {}, body = '') => new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode!, body: b, headers: res.headers })); });
  req.on('error', reject); req.end(body);
});

test('다른 웹사이트와 바뀐 호스트 이름으로는 부를 수 없다', async () => {
  await boot({ HOST: '127.0.0.1' }, 43117);
  assert.equal((await call(43117, '/api/overview')).status, 200);
  assert.equal((await call(43117, '/api/overview', 'GET', { Host: 'evil.example:43117' })).status, 403);
  assert.equal((await call(43117, '/api/settings', 'PUT', {}, '{"name":"TIME_ZONE","value":"UTC"}')).status, 403);
  assert.equal((await call(43117, '/api/settings', 'PUT', { 'x-duet': '1', Origin: 'https://evil.example' }, '{}')).status, 403);
  assert.equal((await call(43117, '/api/settings', 'PUT', { 'x-duet': '1' }, '{"name":"THREADS_ACCESS_TOKEN","value":"very-secret"}')).status, 200);
  const o = await call(43117, '/api/overview');
  assert.equal(JSON.parse(o.body).values.THREADS_ACCESS_TOKEN, true);
  assert.doesNotMatch(o.body, /very-secret/);
  assert.equal((await call(43117, '/..%2fpackage.json')).status, 404);
});

test('다른 기기에 열면 열쇠가 있어야 들어온다', async () => {
  const text = await boot({ HOST: '0.0.0.0' }, 43118);
  const key = text.match(/key=([\w-]+)/)![1]!;
  assert.equal((await call(43118, '/api/overview')).status, 401);
  assert.equal((await call(43118, '/?key=wrong')).status, 401);
  const login = await call(43118, `/?key=${key}`);
  assert.equal(login.status, 303);
  assert.equal((await call(43118, '/api/overview', 'GET', { Cookie: `duet=${key}` })).status, 200);
});
