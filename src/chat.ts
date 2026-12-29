import { check, extractJson, type Schema } from './schema.ts';

export interface Endpoint { name: string; baseUrl: string; key: string; model: string }

/** OpenAI 호환 주소를 쓰는 AI(Muse, Gemini, 사용자가 더한 AI)에게 묻고, 형식에 맞는 JSON을 받는다. */
export async function askJson(ep: Endpoint, system: string, prompt: string, schema: Schema, signal?: AbortSignal): Promise<unknown> {
  const messages = [
    { role: 'system', content: `${system}\n\n아래 JSON Schema에 맞는 JSON 객체 하나만 답한다. 설명이나 코드 울타리는 붙이지 않는다.\n${JSON.stringify(schema)}` },
    { role: 'user', content: prompt },
  ];
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await chat(ep, messages, signal);
    try {
      const value = extractJson(text);
      const wrong = check(schema, value);
      if (!wrong) return value;
      problem = wrong;
    } catch (e) { problem = (e as Error).message; }
    messages.push({ role: 'assistant', content: text }, { role: 'user', content: `형식이 맞지 않습니다: ${problem}. 고친 JSON 객체 하나만 다시 답하세요.` });
  }
  throw new Error(`${ep.name}이(가) 정해진 형식으로 답하지 않았습니다: ${problem}`);
}

async function chat(ep: Endpoint, messages: { role: string; content: string }[], signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(5 * 60_000);
  const res = await fetch(`${ep.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ep.key ? { Authorization: `Bearer ${ep.key}` } : {}) },
    body: JSON.stringify({ model: ep.model, messages }),
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  }).catch((e) => { throw new Error(`${ep.name}에 연결하지 못했습니다: ${(e.cause ?? e).message}`); });
  const body = await res.text();
  if (!res.ok) throw new Error(`${ep.name} 오류 ${res.status}: ${body.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] ?? body.slice(0, 200)}`);
  const text = JSON.parse(body).choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text) throw new Error(`${ep.name}이(가) 빈 답을 보냈습니다`);
  return text;
}

export const ping = (ep: Endpoint) => chat(ep, [{ role: 'user', content: '연결 확인입니다. "ok"라고만 답하세요.' }]);
