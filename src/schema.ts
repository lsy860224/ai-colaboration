export type Schema = Record<string, unknown>;

/** JSON Schema 가운데 이 앱이 쓰는 부분만 검사한다. 문제가 있으면 위치와 이유를, 없으면 null을 돌려준다. */
export function check(schema: Schema, value: unknown, at = '값'): string | null {
  if (Array.isArray(schema.anyOf)) {
    const errors = (schema.anyOf as Schema[]).map((s) => check(s, value, at));
    return errors.includes(null) ? null : errors.find((e) => !e?.includes('다음이어야 합니다')) ?? errors[0] ?? null;
  }
  if ('const' in schema && value !== schema.const) return `${at}은(는) 다음이어야 합니다: ${JSON.stringify(schema.const)}`;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return `${at}은(는) ${schema.enum.join(', ')} 가운데 하나여야 합니다`;
  switch (schema.type) {
    case 'string': return typeof value === 'string' ? null : `${at}은(는) 글자여야 합니다`;
    case 'number': return typeof value === 'number' ? null : `${at}은(는) 숫자여야 합니다`;
    case 'boolean': return typeof value === 'boolean' ? null : `${at}은(는) true나 false여야 합니다`;
    case 'array': {
      if (!Array.isArray(value)) return `${at}은(는) 목록이어야 합니다`;
      for (const [i, v] of value.entries()) {
        const e = check(schema.items as Schema, v, `${at}[${i}]`);
        if (e) return e;
      }
      return null;
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return `${at}은(는) 객체여야 합니다`;
      const props = (schema.properties ?? {}) as Record<string, Schema>;
      for (const k of (schema.required ?? []) as string[]) if (!(k in value)) return `${at}.${k}이(가) 없습니다`;
      for (const [k, v] of Object.entries(value)) {
        if (!props[k]) { if (schema.additionalProperties === false) return `${at}.${k}은(는) 쓰지 않는 항목입니다`; continue; }
        const e = check(props[k], v, `${at}.${k}`);
        if (e) return e;
      }
      return null;
    }
  }
  return null;
}

export const obj = (properties: Record<string, Schema>): Schema =>
  ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
export const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
export const list = (items: Schema): Schema => ({ type: 'array', items });
export const oneOf = (values: readonly string[]): Schema => ({ type: 'string', enum: [...values] });

/** 설명이나 코드 울타리가 섞인 글에서 첫 JSON 객체를 꺼낸다. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) throw new Error('JSON이 없습니다');
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\') { escaped = inString; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('JSON이 중간에 끊겼습니다');
}
