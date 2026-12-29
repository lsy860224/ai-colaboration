import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
// @ts-expect-error 브라우저용 JS라 타입 선언이 없다
import * as core from '../web/core.js';

const ID = '0123456789abcdef0123456789abcdef';
const work = (o: object) => ({ status: '요청', kind: '', owner: '', rank: '', due: '', summary: '', title: '일', at: '2027-01-01', ...o });

test('웹: 사람이 쓴 글이 Notion을 다녀와도 그대로다', () => {
  for (const text of ['[테스트] a*b_c ~x~ `코드` <태그> $5 |표| {값} ^위 \\역', '첫 줄\n둘째 줄', '- 목록처럼 보이는 줄']) {
    assert.equal(core.plain(core.escapeText(text).replaceAll('\n', '<br />')), text);
  }
  assert.equal(core.plain('저장소의 [CLAUDE.md](http://CLAUDE.md)를 읽기'), '저장소의 CLAUDE.md를 읽기', 'Notion이 붙인 링크는 떼어 낸다');
  assert.equal(core.plain('[https://a.com/x\\_y](https://a.com/x_y)'), 'https://a.com/x_y');
  assert.equal(core.plain('[시안](https://a.com/b)와 **굵게**'), '시안 (https://a.com/b)와 굵게');
  assert.equal(core.plain(undefined), '');
});

test('웹: Notion의 한 줄을 읽고, 바뀐 값만 Notion 모양으로 보낸다', () => {
  const row = core.rowOf('work', { url: `https://app.notion.com/p/${ID}`, 요청: '\\[급함\\] 일', 상태: '요청', '알림 보냄': '__YES__', 'date:마감:start': '2027-01-05', '결과 링크': 'javascript:alert(1)' });
  assert.deepEqual([row.id, row.title, row.told, row.due, row.kind, row.link], [ID, '[급함] 일', true, '2027-01-05', '', ''], '없는 값은 빈칸, https가 아닌 링크는 버린다');
  const patch = core.changed(row, { title: '[급함] 일', due: '', kind: '개발' });
  assert.deepEqual(core.propsOf('work', patch), { 'date:마감:start': null, 종류: '개발' });
  assert.deepEqual(core.propsOf('basic', { uses: ['문서'] }), { '쓰는 곳': ['문서'] });
  assert.deepEqual(core.rowOf('basic', { '쓰는 곳': '["앱·템플릿","문서"]' }).uses, ['앱·템플릿', '문서']);
});

test('웹: 데이터베이스에서 거르지 않는 보기를 고른다', () => {
  const view = (id: string, json: string) => `<view url="view://${id}">\n${json}\n</view>`;
  const text = `<data-source url="collection://abc" database-url="x">\n<template id="tpl" name="새 프로젝트"/>\n${view('a', '{"advancedFilter":{"filters":[]},"name":"내가 볼 것","type":"table"}')}\n${view('b', '{"name":"달력","type":"calendar"}')}\n${view('c', '{"name":"상태판","type":"board"}')}\n${view('d', '{"name":"filter 전체","type":"table"}')}`;
  assert.equal(core.databaseOf(text).view, 'view://d');
  assert.equal(core.databaseOf(text).source, 'collection://abc');
  assert.equal(core.databaseOf(view('a', '{"simpleFilters":[],"type":"table"}')).view, '', '모두 거르면 원본을 직접 읽게 비워 둔다');
  assert.deepEqual(core.basesOf('<database url="https://app.notion.com/p/1" data-source-url="collection://w" inline="true">\n\\[프로젝트\\] 작업 요청함\n</database>'), [{ name: '[프로젝트] 작업 요청함', url: 'https://app.notion.com/p/1', source: 'collection://w' }]);
  assert.deepEqual(core.directives('## 지시문 1. 시작\n```txt\n그대로 <둔다>\n```\n## 다른 제목\n글'), [{ title: '지시문 1. 시작', body: '그대로 <둔다>' }]);
});

test('웹: 내 차례에는 사람이 정할 것만 모인다', () => {
  const posts = [{ status: '승인', date: '2027-01-05', posted: '', title: 'a' }, { status: '승인', date: '2027-01-06', posted: '', title: 'b' }, { status: '검수대기', date: '', title: 'c' }];
  const rows = [work({ status: '검수대기', title: '결과' }), work({ status: '검수대기', title: '물음', summary: '질문: 어느 쪽?' }), work({ status: '진행중' }), work({ owner: '나', title: '내 일' }), work({ status: '승인' })];
  const got = core.myTurn(rows, posts, '2027-01-05');
  assert.deepEqual(got.review.map((r: { title: string }) => r.title), ['물음', '결과'], '질문이 먼저');
  assert.deepEqual([got.publish.length, got.check.length, got.mine.length, got.stuck.length], [1, 1, 1, 0]);
  for (const [kind, list] of [['work', core.WORK], ['post', core.POST]]) assert.equal(core.count(list.map((status: string) => ({ status })), kind).reduce((a: number, b: number) => a + b), list.length, '모든 상태가 역 하나에 선다');
});

test('웹: 처리하다 멈춘 일은 10분 뒤에 알아본다', () => {
  const start = new Date(2027, 0, 5, 9, 0).getTime(), row = work({ status: '진행중', summary: core.markNow(start) });
  assert.equal(core.stalled(row, start + 5 * 6e4), false);
  assert.equal(core.stalled(row, start + 11 * 6e4), true);
  assert.equal(core.stalled(work({ status: '진행중', summary: core.markNow(new Date(2026, 11, 31, 23, 50).getTime()) }), new Date(2027, 0, 1, 0, 10).getTime()), true, '해가 바뀌어도');
  assert.equal(core.stalled(work({ status: '진행중', summary: '개발 중' }), start), false);
});

test('웹: Claude의 답을 요약과 본문으로 나눈다', () => {
  assert.deepEqual(core.readResult('**첫째 안**이 낫습니다.\n---\n### 근거\n글\n\n---\n끝'), { summary: '첫째 안이 낫습니다.', body: '### 근거\n글\n\n---\n끝' });
  assert.deepEqual(core.readResult('질문: 누가 읽나요?'), { summary: '질문: 누가 읽나요?', body: '' });
  assert.equal(core.readResult('# 제목\n\n첫 문단입니다.\n\n둘째').summary, '첫 문단입니다.');
  assert.equal(core.toBody('> 인용 <b>\n`a<b` 1~2 $3'), '> 인용 \\<b\\>\n`a<b` 1\\~2 \\$3', '코드와 인용 표시는 두고 나머지만 막는다');
});

test('웹: 지시에 정하지 않은 것을 밝히고, 승인은 맡기지 않는다', () => {
  const basics = core.basicsText([{ title: '색', group: 'UI', status: '초안', text: '초록', uses: ['홍보물'] }, { title: '이름', group: '제품', status: '확정', text: '책방', uses: [] }, { title: '빈칸', group: 'UI', status: '미정', text: '', uses: [] }]);
  assert.equal(basics, '## 제품\n- 이름: 책방\n\n## UI\n- 색 [초안]: 초록');
  const row = work({ title: '화면', what: '목록', done: '열린다', fix: '', url: 'https://app.notion.com/p/x' }), prompt = core.codePrompt(row, { title: '책방' }, '');
  assert.match(prompt, /'승인'으로는 바꾸지 마/);
  assert.match(core.herePrompt(row, { title: '책방', intro: '' }, basics), /색 \[초안\]/);
  assert.equal(new URL(core.codeUrl(prompt, 'me/repo')).searchParams.get('repositories'), 'me/repo');
  assert.equal(new URL(core.codeUrl(prompt, '나중에')).searchParams.has('repositories'), false);
  assert.deepEqual(['개발', '조사·검토', '홍보', ''].map((kind) => core.startsWith(work({ kind }))), ['code', 'here', 'duet', 'any']);
});

test('웹: 오류를 할 일로 바꿔 말하고, 실행됐을지 모르는 오류를 가려낸다', () => {
  assert.equal(core.explain({ code: 'needs_reauth' }).connect, true);
  assert.match(core.explain({ code: 'tool_error', message: 'x {"error":{"code":"usage_limit_reached"}}' }).msg, /조회 한도/);
  assert.equal(core.explain({ code: 'tool_error', message: 'object_not_found' }).gone, true);
  assert.equal(core.didNotRun({ code: 'rate_limited' }), true);
  assert.equal(core.didNotRun({ code: 'server_unavailable' }), false);
  assert.equal(core.didNotRun({}), false);
});

test('웹: 한 장으로 합쳐지고 개인 값이 들어가지 않는다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-'));
  try {
    execFileSync(process.execPath, [join(import.meta.dirname, '../web/build.mjs'), join(dir, 'index.html')]);
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.match(html, /^<!DOCTYPE html>/);
    assert.doesNotMatch(html, /\/\*(STYLE|SCRIPT)\*\/|^(import|export) /m);
    assert.doesNotMatch(html, /[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
  } finally { rmSync(dir, { recursive: true }); }
});
