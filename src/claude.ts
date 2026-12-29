import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Config } from './config.ts';
import type { Schema } from './schema.ts';

export interface ToolCall { name: string; input: Record<string, unknown>; result?: string; isError?: boolean }
export interface ClaudeResult { text: string; data: unknown; costUsd: number; calls: ToolCall[]; tools: string[]; servers: { name: string; status: string }[] }

export interface ClaudeOptions {
  prompt: string;
  system: string;
  cwd?: string;
  /** 켜 둘 기본 도구. 비우면 아무 도구도 없다. */
  tools?: string[];
  /** 묻지 않고 허용할 규칙. 여기 없는 것은 모두 거절된다. */
  allow?: string[];
  schema?: Schema;
  /** claude.ai에 연결해 둔 커넥터(Calendar, Notion 등)를 함께 불러온다. */
  connectors?: boolean;
  /** 저장소의 CLAUDE.md와 설정을 따른다. */
  project?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (text: string) => void;
}

/** 실패했더라도 그때까지 부른 도구를 알 수 있어야 '보냈는지 모름'을 가려낸다. */
export class ClaudeError extends Error {
  calls: ToolCall[];
  constructor(message: string, calls: ToolCall[]) { super(message); this.calls = calls; }
}

const VERB: Record<string, [string, string]> = {
  WebSearch: ['웹 검색', 'query'], WebFetch: ['웹 페이지 읽기', 'url'], Read: ['파일 읽기', 'file_path'],
  Glob: ['파일 찾기', 'pattern'], Grep: ['내용 찾기', 'pattern'], Edit: ['파일 고치기', 'file_path'],
  Write: ['파일 쓰기', 'file_path'], Bash: ['명령 실행', 'command'],
};

function describe(call: ToolCall) {
  const [verb, key] = VERB[call.name] ?? [];
  if (!verb || !key) return call.name.startsWith('mcp__') ? `커넥터 사용: ${call.name.split('__').at(-1)}` : null;
  const value = String(call.input[key] ?? '');
  return `${verb}: ${key === 'file_path' ? value.split('/').slice(-2).join('/') : value.slice(0, 80)}`;
}

export async function runClaude(config: Config, o: ClaudeOptions): Promise<ClaudeResult> {
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--disable-slash-commands',
    '--setting-sources', o.project ? 'project' : '',
    '--tools', (o.tools ?? []).join(','),
    '--permission-mode', 'dontAsk',
    '--settings', JSON.stringify({ permissions: { deny: [`Read(/${config.home}/**/settings.json)`, `Read(/${config.file})`] } }),
  ];
  // 저장소에서 일할 때는 Claude Code 기본 지침이 필요하고, 나머지는 짧은 지침만으로 충분하다
  args.push(o.project ? '--append-system-prompt' : '--system-prompt', o.system);
  if (o.allow?.length) args.push('--allowedTools', o.allow.join(','));
  if (o.schema) args.push('--json-schema', JSON.stringify(o.schema));
  if (!o.connectors) args.push('--strict-mcp-config');
  const extra = process.env.DUET_MCP_CONFIG;
  if (o.connectors && extra) args.push('--mcp-config', extra);
  const model = config.get('CLAUDE_MODEL');
  if (model) args.push('--model', model);

  const signals = [AbortSignal.timeout(o.timeoutMs ?? 15 * 60_000), ...(o.signal ? [o.signal] : [])];
  const signal = AbortSignal.any(signals);
  const child = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd: o.cwd, env: config.childEnv(), signal, stdio: ['pipe', 'pipe', 'pipe'] });

  const calls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  let tools: string[] = [], servers: ClaudeResult['servers'] = [], stderr = '';
  let result: Record<string, unknown> | undefined;

  const closed = new Promise<number | null>((resolve, reject) => {
    child.on('error', (e: NodeJS.ErrnoException) => reject(new ClaudeError(
      e.code === 'ENOENT' ? 'claude 명령을 찾지 못했습니다. Claude Code를 설치하고 로그인하세요.'
        : o.signal?.aborted ? '중지했습니다' : signal.aborted ? '제한 시간을 넘겨 멈췄습니다' : e.message, calls)));
    child.on('close', resolve);
  });
  closed.catch(() => {});
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.stdin.on('error', () => {});
  child.stdin.end(o.prompt);

  for await (const line of createInterface({ input: child.stdout })) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type === 'system' && m.subtype === 'init') { tools = m.tools ?? []; servers = m.mcp_servers ?? []; }
    if (m.type === 'result') result = m;
    if (m.type !== 'assistant' && m.type !== 'user') continue;
    for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (b.type === 'tool_use') {
        const call: ToolCall = { name: b.name, input: b.input ?? {} };
        calls.push(call);
        byId.set(b.id, call);
        const text = describe(call);
        if (text) o.onProgress?.(text);
      }
      if (b.type === 'tool_result') {
        const call = byId.get(b.tool_use_id);
        if (call) {
          call.isError = !!b.is_error;
          call.result = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: { text?: string }) => c.text ?? '').join('\n');
        }
      }
    }
  }
  const code = await closed;

  if (!result) throw new ClaudeError(`Claude가 답을 마치지 못했습니다(종료 코드 ${code}). ${stderr.trim().split('\n').at(-1) ?? ''}`.trim(), calls);
  if (result.is_error) throw new ClaudeError(`Claude 오류: ${String(result.result ?? result.subtype).slice(0, 300)}`, calls);
  if (o.schema && result.structured_output === undefined) throw new ClaudeError('Claude가 정해진 형식으로 답하지 않았습니다', calls);
  return { text: String(result.result ?? ''), data: result.structured_output, costUsd: Number(result.total_cost_usd ?? 0), calls, tools, servers };
}
