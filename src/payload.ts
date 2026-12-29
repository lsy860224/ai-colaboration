import { createHash } from 'node:crypto';
import { list, obj, oneOf, str, check, type Schema } from './schema.ts';
import type { ActionKind, Media, Payloads } from './types.ts';

const media: Schema = list(obj({ type: oneOf(['IMAGE', 'VIDEO']), url: str('누구나 열 수 있는 https 주소') }));

export const PAYLOAD_SCHEMA: Record<ActionKind, Schema> = {
  'threads.post': obj({ text: str('올릴 글 전체. 500자 이내'), media }),
  'instagram.post': obj({ caption: str('캡션 전체. 2,200자 이내'), format: oneOf(['FEED', 'REELS', 'STORIES']), media }),
  'calendar.create': obj({
    title: str(), start: str('2027-01-05T09:00 (종일이면 2027-01-05)'), end: str('start와 같은 모양. 종일이면 마지막 날의 다음 날'),
    allDay: { type: 'boolean' }, description: str(), timeZone: str('Asia/Seoul 같은 IANA 이름'),
  }),
  'gmail.draft': obj({ to: list(str('이메일 주소. 모르면 빈 목록')), subject: str(), body: str() }),
  'notion.handoff': obj({
    title: str(), format: oneOf(['릴스', '캐러셀', '피드', '스토리', 'Threads']), date: str('게시일 2027-01-05. 없으면 빈 글자'),
    brief: str('제작 의뢰 본문: 훅, 핵심 메시지, 장면이나 슬라이드 구성, 행동 유도 문구'),
  }),
  'git.push': obj({ repo: str(), branch: str(), commit: str() }),
};

export const actionSchema = (kinds: readonly ActionKind[]): Schema =>
  list({ anyOf: kinds.map((kind) => obj({ kind: { type: 'string', const: kind }, payload: PAYLOAD_SCHEMA[kind] })) });

/** Threads는 이모지를 UTF-8 바이트 수로 센다. */
export const threadsLength = (text: string) =>
  [...text].reduce((n, c) => n + (/\p{Extended_Pictographic}/u.test(c) ? Buffer.byteLength(c) : 1), 0);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const realDate = (s: string) => {
  const d = new Date(`${s.slice(0, 10)}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s.slice(0, 10) && (s.length === 10 || !Number.isNaN(Date.parse(`${s}Z`)));
};

/** 형식과 서비스 제한을 확인한다. 고쳐야 할 것이 있으면 이유를 돌려준다. */
export function checkPayload(kind: ActionKind, payload: unknown): string | null {
  const wrong = check(PAYLOAD_SCHEMA[kind], payload, '내용');
  if (wrong) return wrong;
  const urls = (m: Media[]) => (m.every((x) => /^https:\/\/\S+$/.test(x.url)) ? null : '사진과 영상 주소는 https로 시작해야 합니다');
  if (kind === 'threads.post') {
    const p = payload as Payloads['threads.post'];
    if (!p.text.trim() && !p.media.length) return '올릴 글이 비어 있습니다';
    if (threadsLength(p.text) > 500) return `Threads 글은 500자까지입니다(지금 ${threadsLength(p.text)}자)`;
    if (p.media.length > 20) return 'Threads에는 사진과 영상을 20개까지 올릴 수 있습니다';
    return urls(p.media);
  }
  if (kind === 'instagram.post') {
    const p = payload as Payloads['instagram.post'];
    if (!p.media.length) return 'Instagram에는 사진이나 영상 주소가 있어야 합니다';
    if (p.caption.length > 2200) return `캡션은 2,200자까지입니다(지금 ${p.caption.length}자)`;
    if (p.media.length > 10) return 'Instagram에는 10개까지 올릴 수 있습니다';
    if (p.format !== 'FEED' && p.media.length !== 1) return '릴스와 스토리에는 파일 하나만 올립니다';
    if (p.format === 'REELS' && p.media[0]?.type !== 'VIDEO') return '릴스에는 영상이 있어야 합니다';
    return urls(p.media);
  }
  if (kind === 'calendar.create') {
    const p = payload as Payloads['calendar.create'];
    const shape = p.allDay ? DAY : MINUTE;
    if (!p.title.trim()) return '일정 제목이 비어 있습니다';
    if (![p.start, p.end].every((s) => shape.test(s) && realDate(s))) return `날짜는 ${p.allDay ? '2027-01-05' : '2027-01-05T09:00'} 모양이어야 합니다`;
    if (p.end <= p.start) return '끝이 시작보다 뒤여야 합니다';
    try { new Intl.DateTimeFormat('ko', { timeZone: p.timeZone }); } catch { return `모르는 시간대입니다: ${p.timeZone}`; }
  }
  if (kind === 'gmail.draft') {
    const p = payload as Payloads['gmail.draft'];
    if (p.to.some((a) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a))) return '이메일 주소가 올바르지 않습니다';
    if (!p.subject.trim() || !p.body.trim()) return '제목과 본문이 있어야 합니다';
  }
  if (kind === 'notion.handoff') {
    const p = payload as Payloads['notion.handoff'];
    if (!p.title.trim() || !p.brief.trim()) return '제목과 의뢰 본문이 있어야 합니다';
    if (p.date && !(DAY.test(p.date) && realDate(p.date))) return '게시일은 2027-01-05 모양이어야 합니다';
  }
  return null;
}

/** 승인은 이 값에 묶인다. 승인한 뒤 내용이 한 글자라도 바뀌면 승인이 풀린다. */
export function hashOf(kind: ActionKind, payload: unknown): string {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
  return createHash('sha256').update(JSON.stringify([kind, sorted(payload)])).digest('hex').slice(0, 24);
}
