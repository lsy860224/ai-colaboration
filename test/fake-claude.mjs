#!/usr/bin/env node
// 테스트용 가짜 Claude Code. 받은 스키마를 보고 어떤 역할인지 가려 정해진 답을 stream-json으로 낸다.
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
const out = (m) => console.log(JSON.stringify(m));
let prompt = '';
for await (const c of process.stdin) prompt += c;
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, prompt, secret: process.env.THREADS_ACCESS_TOKEN ?? null }) + '\n');

const mode = process.env.FAKE_MODE ?? '';
const schema = opt('--json-schema') ? JSON.parse(opt('--json-schema')).properties : null;
const connectors = !args.includes('--strict-mcp-config');
const tools = connectors ? ['mcp__claude_ai_Google_Calendar__create_event', 'mcp__claude_ai_Google_Calendar__delete_event'] : [];
out({ type: 'system', subtype: 'init', tools, mcp_servers: [] });
const done = (extra) => out({ type: 'result', is_error: false, result: 'ok', total_cost_usd: 0.01, ...extra });

if (schema?.goal) {
  done({ structured_output: { goal: '알린다', tasks: [
    { id: 't1', agent: 'claude', title: '조사', instructions: '조사한다', dependsOn: [] },
    { id: 't2', agent: 'muse', title: '글쓰기', instructions: '쓴다', dependsOn: ['t1'] },
    ...(prompt.includes('현재 폴더') ? [{ id: 't3', agent: 'code', title: '개발', instructions: '고친다', dependsOn: [] }] : []),
  ] } });
} else if (schema?.conflicts) {
  const id = prompt.match(/<승인대기 id="(\w+)"/)?.[1];
  done({ structured_output: { overview: '준비됐습니다', conflicts: [{ text: '날짜가 다릅니다', actions: [id ?? 'x', 'made-up'] }], decisions: ['가격'] } });
} else if (schema?.commitMessage) {
  writeFileSync('new.txt', 'hello\n');
  done({ structured_output: { summary: '고침', document: '# 고침', commitMessage: '파일을 더함' } });
} else if (schema?.actions) {
  done({ structured_output: { summary: '씀', document: '초안', actions: [{ kind: 'threads.post', payload: { text: '안녕하세요', media: [] } }] } });
} else if (schema?.summary) {
  if (mode === 'fail-research') out({ type: 'result', is_error: true, result: '한도 초과' });
  else done({ structured_output: { summary: '조사함', document: '결과 문서' } });
} else if (prompt.includes('<작업>')) {
  const p = JSON.parse(prompt.split('<작업>\n')[1].split('\n</작업>')[0]);
  const input = { summary: mode === 'changed' ? '다른 제목' : p.title, startTime: `${p.start}:00`, endTime: p.end, timeZone: p.timeZone };
  const n = mode === 'none' ? 0 : mode === 'twice' ? 2 : 1;
  for (let i = 0; i < n; i++) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `c${i}`, name: tools[0], input }] } });
    if (mode === 'cut') process.exit(1);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `c${i}`, is_error: mode === 'refused', content: [{ type: 'text', text: mode === 'refused' ? '권한 없음' : '{"id":"ev1","htmlLink":"https://www.google.com/calendar/event?eid=abc"}' }] }] } });
  }
  done({});
} else done({});
