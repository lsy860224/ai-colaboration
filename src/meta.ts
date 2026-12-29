import type { Config } from './config.ts';
import { UncertainError, type Media, type Payloads } from './types.ts';

/**
 * Threads와 Instagram은 같은 순서로 올린다: 그릇 만들기 → 처리 끝날 때까지 기다리기 → 공개.
 * 공개하기 전까지의 실패는 다시 시도해도 된다. 공개 요청이 끊기면 올라갔는지 알 수 없으므로 UncertainError로 알린다.
 */
const SITES = {
  threads: { label: 'Threads', tokenName: 'THREADS_ACCESS_TOKEN', base: () => process.env.THREADS_API_BASE || 'https://graph.threads.net/v1.0', create: 'me/threads', publish: 'me/threads_publish', status: 'status', problem: 'error_message', grant: 'th_refresh_token' },
  instagram: { label: 'Instagram', tokenName: 'INSTAGRAM_ACCESS_TOKEN', base: () => process.env.INSTAGRAM_API_BASE || 'https://graph.instagram.com', create: 'me/media', publish: 'me/media_publish', status: 'status_code', problem: 'status', grant: 'ig_refresh_token' },
} as const;
export type Site = keyof typeof SITES;
type Json = Record<string, unknown>;

/** 토큰 자리에 이 값을 넣으면 앱은 토큰을 보내지 않는다. 바깥 프록시가 Authorization 헤더를 붙이는 환경에서 쓴다. */
const INJECTED = 'proxy';

class GraphError extends Error { sent: boolean; constructor(message: string, sent: boolean) { super(message); this.sent = sent; } }

async function graph(config: Config, site: Site, method: 'GET' | 'POST', path: string, params: Record<string, string>): Promise<Json> {
  const s = SITES[site], token = config.get(s.tokenName);
  if (!token) throw new Error(`${s.label} 토큰이 없습니다. '연결'에서 넣으세요.`);
  const body = new URLSearchParams({ ...params, ...(token === INJECTED ? {} : { access_token: token }) });
  const url = path.startsWith('/') ? new URL(path, s.base()).href : `${s.base()}/${path}`;
  let res: Response;
  try {
    res = await fetch(method === 'GET' ? `${url}?${body}` : url, { method, ...(method === 'POST' ? { body } : {}), signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    // 주소에 토큰이 들어 있으므로 원래 오류 문구를 그대로 내보내지 않는다
    const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    throw new GraphError(`${s.label}에 연결하지 못했습니다(${code})`, !['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(code));
  }
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text); } catch { /* 아래에서 상태 코드로 알린다 */ }
  if (!res.ok || json.error) {
    const err = json.error as { message?: string; code?: number; error_user_msg?: string } | undefined;
    const reason = err?.error_user_msg ?? err?.message ?? text.slice(0, 200);
    throw new GraphError(`${s.label} 오류${err?.code ? ` ${err.code}` : ` ${res.status}`}: ${reason}${err?.code === 190 ? ' (토큰을 새로 받으세요)' : ''}`, res.status >= 500);
  }
  return json;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const POLL_MS = () => Number(process.env.DUET_POLL_MS ?? 3000);

async function ready(config: Config, site: Site, id: string) {
  const s = SITES[site];
  for (let i = 0; i < 100; i++) {
    const r = await graph(config, site, 'GET', id, { fields: `${s.status},${s.problem}` });
    const status = r[s.status];
    if (status === 'FINISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') throw new Error(`${s.label}이(가) 파일을 처리하지 못했습니다: ${r[s.problem] ?? status}`);
    await wait(POLL_MS());
  }
  throw new Error(`${s.label}이(가) 파일을 처리하는 데 너무 오래 걸립니다. 잠시 뒤 다시 시도하세요.`);
}

async function publish(config: Config, site: Site, items: Record<string, string>[], single: Record<string, string>, text: Record<string, string>) {
  const s = SITES[site];
  const create = async (params: Record<string, string>) => {
    const id = String((await graph(config, site, 'POST', s.create, params)).id);
    await ready(config, site, id);
    return id;
  };
  let container: string;
  if (items.length > 1) {
    const children: string[] = [];
    for (const item of items) children.push(await create({ ...item, is_carousel_item: 'true' }));
    container = await create({ media_type: 'CAROUSEL', children: children.join(','), ...text });
  } else container = await create({ ...single, ...items[0], ...text });

  let id: string;
  try { id = String((await graph(config, site, 'POST', s.publish, { creation_id: container })).id); }
  catch (e) {
    if (e instanceof GraphError && e.sent) throw new UncertainError(`${e.message}. 올라갔는지 ${s.label}에서 직접 확인하세요.`);
    throw e;
  }
  const link = await graph(config, site, 'GET', id, { fields: 'permalink' }).catch(() => ({}) as Json);
  return { externalId: id, ...(typeof link.permalink === 'string' ? { url: link.permalink } : {}) };
}

export const postThreads = (config: Config, p: Payloads['threads.post']) =>
  publish(config, 'threads', p.media.map((m) => ({ media_type: m.type, ...source(m) })), { media_type: 'TEXT' }, { text: p.text });

export const postInstagram = (config: Config, p: Payloads['instagram.post']) => {
  const type = (m: Media): Record<string, string> =>
    p.format === 'STORIES' ? { media_type: 'STORIES' } : m.type === 'VIDEO' ? { media_type: p.media.length > 1 ? 'VIDEO' : 'REELS' } : {};
  return publish(config, 'instagram', p.media.map((m) => ({ ...type(m), ...source(m) })), {}, p.format === 'STORIES' ? {} : { caption: p.caption });
};

const source = (m: Media): Record<string, string> => (m.type === 'VIDEO' ? { video_url: m.url } : { image_url: m.url });

export async function whoami(config: Config, site: Site): Promise<string> {
  const me = await graph(config, site, 'GET', 'me', { fields: site === 'threads' ? 'id,username' : 'user_id,username' });
  return `@${me.username}`;
}

const WEEK = 7 * 86_400_000;

/** 긴 토큰은 60일 뒤 끝난다. 일주일마다 새로 고쳐 두면 앱을 쓰는 동안에는 끊기지 않는다. */
export async function refreshToken(config: Config, site: Site) {
  const s = SITES[site], at = config.savedAt(s.tokenName);
  if (!at || config.fromEnv(s.tokenName) || Date.now() - Date.parse(at) < WEEK) return;
  const r = await graph(config, site, 'GET', '/refresh_access_token', { grant_type: s.grant });
  if (typeof r.access_token === 'string') config.set(s.tokenName, r.access_token);
}
