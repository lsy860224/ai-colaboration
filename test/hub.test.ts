import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Config } from '../src/config.ts';
import { executors, Hub } from '../src/hub.ts';
import type { Action, Payloads } from '../src/types.ts';
import { finished, graph, planned, setup, until } from './helpers.ts';

test('계획부터 게시까지: 승인하기 전에는 아무것도 나가지 않는다', async () => {
  const { config, calls } = setup();
  const g = await graph();
  config.set('THREADS_ACCESS_TOKEN', 'tok');
  const hub = new Hub(config);
  const p = await finished(hub);
  assert.deepEqual(p.tasks.map((t) => [t.id, t.status, t.substitute]), [['t1', 'done', false], ['t2', 'done', true]]);
  assert.match(calls().find((c: any) => c.prompt.includes('네가 맡은 일: 글쓰기')).prompt, /앞 단계의 결과:[^]*결과 문서/, '앞 단계의 결과를 넘겨받는다');
  const a = p.actions[0]!;
  assert.equal(a.status, 'proposed');
  assert.equal(g.seen.length, 0);

  await hub.approve(p.id, a.id, a.hash);
  assert.equal(a.status, 'done');
  assert.equal(a.url, 'https://example.com/post2');
  assert.deepEqual(g.seen.filter((s) => s.method === 'POST').map((s) => [s.path, s.params.text ?? s.params.creation_id]), [['/v1.0/me/threads', '안녕하세요'], ['/v1.0/me/threads_publish', 'box1']]);
  assert.throws(() => hub.approve(p.id, a.id, a.hash), /이미 처리/);
  assert.equal(g.published(), 1);
  assert.match(readFileSync(p.tasks[0]!.file!, 'utf8'), /^---\nproject: "시험"/);
  g.close();
});

test('본 내용과 다르면 승인되지 않고, 고치면 예약과 승인이 풀린다', async () => {
  const { config } = setup();
  const hub = new Hub(config, { ...executors(config), 'threads.post': async () => { throw new Error('부르면 안 된다'); } });
  const p = await finished(hub);
  const a = p.actions[0]!, seen = a.hash;
  await hub.approve(p.id, a.id, seen, new Date(Date.now() + 3_600_000).toISOString());
  assert.equal(a.status, 'scheduled');
  hub.edit(p.id, a.id, { text: '바뀐 글', media: [] });
  assert.equal(a.status, 'proposed');
  assert.equal(a.scheduledAt, undefined);
  assert.throws(() => hub.approve(p.id, a.id, seen), /내용이 바뀌었습니다/);
  assert.throws(() => hub.edit(p.id, a.id, { text: '가'.repeat(501), media: [] }), /500자/);
  await hub.tick(Date.now() + 7_200_000);
  assert.equal(a.status, 'proposed');
});

test('공개 요청이 끊기면 다시 올리지 않고 사람에게 확인을 맡긴다', async () => {
  const { config } = setup();
  const g = await graph((res) => { res.destroy(); return true; });
  config.set('THREADS_ACCESS_TOKEN', 'secret-token');
  const hub = new Hub(config);
  const p = await finished(hub);
  const a = p.actions[0]!;
  await hub.approve(p.id, a.id, a.hash);
  assert.equal(a.status, 'unknown');
  assert.doesNotMatch(JSON.stringify(p), /secret-token/);
  assert.throws(() => hub.approve(p.id, a.id, a.hash), /이미 처리/);
  assert.throws(() => hub.edit(p.id, a.id, a.payload), /고칠 수 없습니다/);
  assert.equal(g.published(), 1);
  hub.settle(p.id, a.id, true, 'https://www.threads.com/@x/post/1');
  assert.equal(a.status, 'done');
  g.close();
});

test('토큰이 틀리면 실패로 남고, 고친 뒤 다시 승인할 수 있다', async () => {
  const { config } = setup();
  const g = await graph();
  config.set('THREADS_ACCESS_TOKEN', 'bad');
  const hub = new Hub(config);
  const p = await finished(hub);
  const a = p.actions[0]!;
  await hub.approve(p.id, a.id, a.hash);
  assert.equal(a.status, 'failed');
  assert.match(a.error!, /토큰을 새로 받으세요/);
  config.set('THREADS_ACCESS_TOKEN', 'good');
  await hub.approve(p.id, a.id, a.hash);
  assert.equal(a.status, 'done');
  g.close();
});

test('앱이 꺼졌다 켜지면 보내던 것은 확인 필요, 하던 일은 중단으로 남는다', async () => {
  const { home, config } = setup();
  let sent = 0;
  const hub = new Hub(config, { ...executors(config), 'threads.post': () => { sent++; return new Promise(() => {}); } });
  const p = await finished(hub);
  p.tasks[0]!.status = 'running';
  void hub.approve(p.id, p.actions[0]!.id, p.actions[0]!.hash);
  const again = new Hub(new Config(home), { ...executors(config), 'threads.post': async () => { sent++; return {}; } });
  const q = again.get(p.id);
  assert.equal(q.actions[0]!.status, 'unknown');
  assert.equal(q.tasks[0]!.status, 'stopped');
  await again.tick(Date.now() + 1e9);
  assert.equal(sent, 1);
});

test('예약은 제시간에 한 번만 나가고, 너무 늦으면 다시 묻는다', async () => {
  const { config } = setup();
  let sent = 0;
  const hub = new Hub(config, { ...executors(config), 'threads.post': async () => { sent++; return { url: 'https://example.com/1' }; } });
  const p = await finished(hub), a = p.actions[0]!;
  const at = Date.now() + 60_000;
  assert.throws(() => hub.approve(p.id, a.id, a.hash, new Date(Date.now() - 1000).toISOString()), /지금보다 뒤/);
  await hub.approve(p.id, a.id, a.hash, new Date(at).toISOString());
  await hub.tick(at - 1000);
  assert.equal(sent, 0);
  await Promise.all([hub.tick(at + 1000), hub.tick(at + 1000)]);
  assert.equal(sent, 1);
  assert.equal(a.status, 'done');

  const q = await finished(hub), b = q.actions[0]!;
  await hub.approve(q.id, b.id, b.hash, new Date(at).toISOString());
  await hub.tick(at + 3 * 3_600_000);
  assert.equal(b.status, 'proposed');
  assert.match(b.error!, /놓쳤습니다/);
  assert.equal(sent, 1);
});

test('실패한 일을 기다리는 일은 시작하지 않고, 다시 시키면 이어서 한다', async () => {
  const { config, calls } = setup();
  process.env.FAKE_MODE = 'fail-research';
  const hub = new Hub(config);
  const p = await finished(hub);
  assert.deepEqual(p.tasks.map((t) => t.status), ['failed', 'waiting']);
  assert.match(p.tasks[0]!.error!, /한도 초과/);
  process.env.FAKE_MODE = '';
  hub.retry(p.id, 't1', '짧게');
  await until(() => p.status === 'idle');
  assert.deepEqual(p.tasks.map((t) => t.status), ['done', 'done']);
  assert.ok(calls().some((c: any) => c.prompt.includes('네가 맡은 일: 조사') && c.prompt.includes('- 짧게')));
  hub.retry(p.id, 't1');
  await until(() => p.status === 'idle');
  assert.deepEqual(p.actions.map((a) => a.status), ['rejected', 'proposed']);
});

test('개발은 별도 브랜치에서 하고, 승인한 커밋만 푸시한다', async () => {
  const { home, config } = setup();
  const repo = join(home, 'repo'), remote = join(home, 'remote.git');
  mkdirSync(repo);
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'a'); git(repo, 'remote', 'add', 'origin', remote);

  const hub = new Hub(config);
  const p = await finished(hub, { repo });
  assert.equal(existsSync(join(repo, 'new.txt')), false, '원래 폴더는 그대로다');
  assert.equal(git(repo, 'status', '--porcelain'), '');
  assert.match(p.tasks[2]!.diff!, /\+hello/);
  assert.equal(git(remote, 'branch', '--list'), '', '승인 전에는 푸시하지 않는다');
  const a = p.actions.find((x) => x.kind === 'git.push') as Action;
  await hub.approve(p.id, a.id, a.hash);
  assert.equal(a.status, 'done', a.error);
  assert.equal(git(remote, 'rev-parse', p.branch!), (a.payload as Payloads['git.push']).commit);
});

test('AI 프로세스에 게시 토큰을 넘기지 않고, 정한 도구만 허용한다', async () => {
  const { config, calls } = setup();
  process.env.THREADS_ACCESS_TOKEN = 'from-env';
  const hub = new Hub(config);
  await finished(hub);
  delete process.env.THREADS_ACCESS_TOKEN;
  assert.ok(calls().length >= 3);
  for (const c of calls()) {
    assert.equal(c.secret, null);
    assert.ok(c.args.includes('dontAsk') && c.args.includes('--strict-mcp-config'));
    assert.ok(!c.args.some((x: string) => /bypass|dangerously/.test(x)));
  }
  config.set('THREADS_ACCESS_TOKEN', 'x');
  assert.equal(statSync(config.file).mode & 0o077, 0, '다른 사용자가 설정 파일을 읽을 수 없다');
});

test('계획에서 뺀 일을 기다리던 일은 그 앞을 기다린다', async () => {
  const { config } = setup();
  const hub = new Hub(config);
  const p = await planned(hub);
  hub.removeTask(p.id, 't1');
  assert.deepEqual(p.tasks.map((t) => [t.id, t.dependsOn]), [['t2', []]]);
});

test('일이 모두 끝나면 결과를 맞대어 보고, 고친 제안에서는 경고를 거둔다', async () => {
  const { config, calls } = setup();
  const hub = new Hub(config);
  const p = await finished(hub, { agents: ['claude', 'muse'] });
  assert.deepEqual(p.review?.conflicts, [{ text: '날짜가 다릅니다', actions: [p.actions[0]!.id] }], '없는 제안을 가리키는 id는 버린다');
  assert.ok(calls().at(-1).prompt.includes('안녕하세요'), '승인 대기 내용도 함께 본다');
  hub.edit(p.id, p.actions[0]!.id, { text: '고친 글', media: [] });
  assert.deepEqual(p.review?.conflicts, []);
});

test('직접 처리한 것은 앱이 내보내지 않고 끝난 일로 남는다', async () => {
  const { config } = setup();
  const g = await graph();
  config.set('THREADS_ACCESS_TOKEN', 'tok');
  const hub = new Hub(config);
  const p = await finished(hub, { agents: ['claude', 'muse'] });
  assert.throws(() => hub.manual(p.id, p.actions[0]!.id, 'javascript:alert(1)'), /https/);
  hub.manual(p.id, p.actions[0]!.id, 'https://www.threads.com/@me/post/1');
  assert.equal(p.actions[0]!.status, 'done');
  assert.throws(() => hub.approve(p.id, p.actions[0]!.id, p.actions[0]!.hash), /이미 처리/);
  assert.equal(g.seen.length, 0);
  g.close();
});

test('고쳐 달라고 하면 지난 제안을 넘기고, 이미 나간 것은 다시 제안하지 말라고 알린다', async () => {
  const { config, calls } = setup();
  const hub = new Hub(config);
  const p = await finished(hub, { agents: ['claude', 'muse'] });
  const ask = () => calls().filter((c: any) => c.prompt.includes('네가 맡은 일: 글쓰기')).at(-1).prompt as string;
  hub.retry(p.id, 't2', '더 짧게');
  await until(() => p.status === 'idle', '다시 하기');
  assert.match(ask(), /지난번에 제안했지만[^]*안녕하세요[^]*- 더 짧게/);
  assert.deepEqual(p.actions.map((a) => a.status), ['rejected', 'proposed']);
  hub.manual(p.id, p.actions[1]!.id);
  hub.retry(p.id, 't2', '하나 더');
  await until(() => p.status === 'idle', '다시 하기');
  assert.match(ask(), /이미 나간 내용이다[^]*안녕하세요/);
  assert.equal(p.actions[1]!.status, 'done');
});
