import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
// @ts-expect-error 브라우저용 JS라 타입 선언이 없다
import * as core from '../web/core.js';

const ALL = ['event', 'mail', 'post', 'code'];
const wrap = (list: unknown) => `본문\n\n\`\`\`actions\n${JSON.stringify(list)}\n\`\`\``;

test('웹: 답에서 제안을 떼어 내고, 맡지 않은 일과 틀린 날짜는 버린다', () => {
  const list = [{ kind: 'event', title: '회의', start: '2027-01-05T09:00', end: '2027-01-05T08:00' }, { kind: 'event', title: '없는 날', start: '2027-02-30T09:00' }, { kind: 'post', text: '글' }];
  const got = core.readReply(wrap(list), ['event'], 'x');
  assert.equal(got.text, '본문');
  assert.equal(got.actions.length, 1);
  assert.equal(got.actions[0].end, '2027-01-05T10:00', '끝이 시작보다 빠르면 한 시간으로');
  assert.equal(got.bad, 2);
  assert.deepEqual(core.readReply('본문\n```actions\n[{"kind":', ALL, 'x'), { text: '본문', actions: [], bad: 1 }, '잘린 제안은 화면에 남기지 않는다');
});

test('웹: 계획에서 없는 AI와 앞뒤가 꼬인 순서를 고친다', () => {
  const ais = core.roster({}).filter((a: { id: string }) => a.id !== 'gemini');
  const got = core.readPlan({ title: '일', tasks: [{ id: 'a', ai: 'claude', title: '조사', after: ['b'] }, { id: 'b', ai: 'muse', title: '글', after: ['a'], reads: ['web', '비밀'] }, { id: 'c', ai: 'gemini', title: '일정' }] }, ais);
  assert.deepEqual(got.tasks.map((t: { id: string; after: string[]; reads: string[] }) => [t.id, t.after, t.reads]), [['a', [], []], ['b', ['a'], ['web']]]);
  assert.equal(core.readPlan({ tasks: [] }, ais), null);
});

test('웹: 연결 오류를 할 일로 바꿔 말하고, 실행됐을지 모르는 오류를 가려낸다', () => {
  assert.equal(core.explain({ code: 'tool_error', message: 'rejected the credential for this team (401)' }, 'Vercel').fix, 'auth');
  assert.equal(core.explain({ code: 'tool_error', message: 'Insufficient credits (402)' }, 'Vercel').fix, 'pay');
  assert.equal(core.didNotRun({ code: 'rate_limited' }), true);
  assert.equal(core.didNotRun({ code: 'server_unavailable' }), false);
  assert.equal(core.didNotRun({}), false);
});

test('웹: 모델 답의 여러 모양을 읽는다', () => {
  for (const r of [{ payload: { text: '답' } }, { structuredContent: { result: { text: '답' } } }, { content: [{ type: 'text', text: '답' }] }]) assert.equal(core.textOf(r).text, '답');
  assert.equal(core.textOf({ payload: { text: '답', finishReason: 'length' } }).cut, true);
});

test('웹: 한 장으로 합쳐지고 개인 값이 들어가지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-'));
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, '../web/build.mjs'), join(dir, 'index.html')]);
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(html, /^<!DOCTYPE html>/);
    assert.doesNotMatch(html, /\/\*(STYLE|SCRIPT)\*\/|^(import|export) /m);
    assert.doesNotMatch(html, /team_[A-Za-z0-9]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
  } finally { rmSync(dir, { recursive: true }); }
});
