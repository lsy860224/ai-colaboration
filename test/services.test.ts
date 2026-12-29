import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { askJson } from '../src/chat.ts';
import { perform } from '../src/connector.ts';
import { postInstagram, postThreads, refreshToken } from '../src/meta.ts';
import { checkPayload, hashOf, threadsLength } from '../src/payload.ts';
import { checkPlan } from '../src/planner.ts';
import { extractJson, obj, str } from '../src/schema.ts';
import { UncertainError } from '../src/types.ts';
import { graph, setup } from './helpers.ts';

const event = { title: '게시', start: '2027-01-05T09:00', end: '2027-01-05T09:30', allDay: false, description: '', timeZone: 'Asia/Seoul' };

test('캘린더: 부른 기록을 앱이 직접 확인한다', async () => {
  const { config, calls } = setup();
  const run = (mode: string) => { process.env.FAKE_MODE = mode; return perform(config, 'calendar.create', event); };
  assert.deepEqual(await run(''), { url: 'https://www.google.com/calendar/event?eid=abc', externalId: 'ev1' });
  const allowed = calls().at(-1).args[calls().at(-1).args.indexOf('--allowedTools') + 1];
  assert.equal(allowed, 'mcp__claude_ai_Google_Calendar__create_event', '지우는 도구는 허용하지 않는다');
  await assert.rejects(run('changed'), (e) => e instanceof UncertainError && /제목/.test(e.message));
  await assert.rejects(run('twice'), (e) => e instanceof UncertainError && /2번/.test(e.message));
  await assert.rejects(run('cut'), (e) => e instanceof UncertainError);
  await assert.rejects(run('none'), (e) => !(e instanceof UncertainError) && /아무것도/.test((e as Error).message));
  await assert.rejects(run('refused'), (e) => !(e instanceof UncertainError) && /권한 없음/.test((e as Error).message));
});

test('Threads와 Instagram에 사진을 여러 장 올린다', async () => {
  const { config } = setup();
  const g = await graph();
  config.set('THREADS_ACCESS_TOKEN', 't'); config.set('INSTAGRAM_ACCESS_TOKEN', 'i');
  const media = [1, 2].map((n) => ({ type: 'IMAGE' as const, url: `https://example.com/${n}.jpg` }));
  await postThreads(config, { text: '글', media });
  await postInstagram(config, { caption: '캡션', format: 'FEED', media });
  await postInstagram(config, { caption: '캡션', format: 'REELS', media: [{ type: 'VIDEO', url: 'https://example.com/v.mp4' }] });
  const posts = g.seen.filter((s) => s.method === 'POST').map(({ path, params: { access_token, ...p } }) => [path, p]);
  assert.deepEqual(posts, [
    ['/v1.0/me/threads', { media_type: 'IMAGE', image_url: 'https://example.com/1.jpg', is_carousel_item: 'true' }],
    ['/v1.0/me/threads', { media_type: 'IMAGE', image_url: 'https://example.com/2.jpg', is_carousel_item: 'true' }],
    ['/v1.0/me/threads', { media_type: 'CAROUSEL', children: 'box1,box2', text: '글' }],
    ['/v1.0/me/threads_publish', { creation_id: 'box3' }],
    ['/me/media', { image_url: 'https://example.com/1.jpg', is_carousel_item: 'true' }],
    ['/me/media', { image_url: 'https://example.com/2.jpg', is_carousel_item: 'true' }],
    ['/me/media', { media_type: 'CAROUSEL', children: 'box5,box6', caption: '캡션' }],
    ['/me/media_publish', { creation_id: 'box7' }],
    ['/me/media', { media_type: 'REELS', video_url: 'https://example.com/v.mp4', caption: '캡션' }],
    ['/me/media_publish', { creation_id: 'box9' }],
  ]);
  g.close();
});

test('토큰은 일주일이 지나면 새로 고친다', async () => {
  const { config } = setup();
  const g = await graph();
  config.set('THREADS_ACCESS_TOKEN', 'old');
  await refreshToken(config, 'threads');
  assert.equal(config.get('THREADS_ACCESS_TOKEN'), 'old');
  config.savedAt = () => new Date(Date.now() - 8 * 86_400_000).toISOString();
  await refreshToken(config, 'threads');
  assert.equal(config.get('THREADS_ACCESS_TOKEN'), 'new-token');
  assert.equal(g.seen.at(-1)!.path, '/refresh_access_token');
  g.close();
});

test('다른 AI가 형식을 틀리면 이유를 알려 주고 한 번 더 묻는다', async () => {
  const answers = ['설명만 있음', '```json\n{"a":"좋음"}\n```'];
  const bodies: { messages: { content: string }[] }[] = [];
  const server = createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    bodies.push(JSON.parse(b));
    res.end(JSON.stringify({ choices: [{ message: { content: answers.shift() } }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ep = { name: 'X', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, key: 'k', model: 'm' };
  assert.deepEqual(await askJson(ep, 's', 'p', obj({ a: str() })), { a: '좋음' });
  assert.match(bodies[1]!.messages.at(-1)!.content, /JSON이 없습니다/);
  server.close();
});

test('내보낼 내용 검사', () => {
  assert.equal(checkPayload('calendar.create', event), null);
  assert.match(checkPayload('calendar.create', { ...event, start: '2027-02-30T09:00' })!, /모양/);
  assert.match(checkPayload('calendar.create', { ...event, end: event.start })!, /뒤여야/);
  assert.match(checkPayload('calendar.create', { ...event, timeZone: '서울' })!, /시간대/);
  assert.match(checkPayload('instagram.post', { caption: '', format: 'FEED', media: [] })!, /사진이나 영상/);
  assert.match(checkPayload('threads.post', { text: 'a', media: [{ type: 'IMAGE', url: 'http://x' }] })!, /https/);
  assert.match(checkPayload('gmail.draft', { to: ['a'], subject: 's', body: 'b' })!, /주소/);
  assert.equal(threadsLength('가나🙂'), 6);
  assert.equal(hashOf('threads.post', { text: 'a', media: [] }), hashOf('threads.post', { media: [], text: 'a' }));
  assert.notEqual(hashOf('threads.post', { text: 'a', media: [] }), hashOf('threads.post', { text: 'a ', media: [] }));
});

test('꼬인 계획은 받지 않는다', () => {
  const t = (id: string, dependsOn: string[], agent = 'claude') => ({ id, agent, title: id, instructions: '', dependsOn });
  assert.equal(checkPlan([t('a', []), t('b', ['a'])], ['claude']), null);
  assert.match(checkPlan([t('a', ['b']), t('b', ['a'])], ['claude'])!, /서로를 기다려/);
  assert.match(checkPlan([t('a', ['z'])], ['claude'])!, /없는 할 일/);
  assert.match(checkPlan([t('a', [], 'gpt')], ['claude'])!, /맡을 AI/);
  assert.deepEqual(extractJson('답: {"a":"}\\""} 끝'), { a: '}"' });
});
