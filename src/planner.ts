import { agentsOf, now } from './agents.ts';
import { runClaude } from './claude.ts';
import type { Config } from './config.ts';
import { list, obj, oneOf, str } from './schema.ts';
import type { Project, Task } from './types.ts';

interface Draft { goal: string; tasks: { id: string; agent: string; title: string; instructions: string; dependsOn: string[] }[] }

/** 순서가 꼬였거나 없는 AI에게 맡긴 계획은 실행하지 않는다. */
export function checkPlan(tasks: Draft['tasks'], agents: string[]): string | null {
  if (!tasks.length) return '할 일이 없습니다';
  const ids = new Set(tasks.map((t) => t.id));
  if (ids.size !== tasks.length) return '할 일 번호가 겹칩니다';
  for (const t of tasks) {
    if (!agents.includes(t.agent)) return `'${t.title}'을(를) 맡을 AI가 없습니다: ${t.agent}`;
    const missing = t.dependsOn.find((d) => !ids.has(d));
    if (missing) return `'${t.title}'이(가) 없는 할 일(${missing})을 기다립니다`;
  }
  const left = new Map(tasks.map((t) => [t.id, t.dependsOn]));
  while (left.size) {
    const free = [...left].filter(([, deps]) => deps.every((d) => !left.has(d)));
    if (!free.length) return '할 일이 서로를 기다려 시작할 수 없습니다';
    for (const [id] of free) left.delete(id);
  }
  return null;
}

export async function makePlan(config: Config, project: Project, signal: AbortSignal, onProgress: (t: string) => void): Promise<{ goal: string; tasks: Task[]; costUsd: number }> {
  const agents = agentsOf(config).filter((a) => project.agents.includes(a.id) && (a.id !== 'code' || project.repo));
  if (!agents.length) throw new Error('일을 맡을 AI를 하나 이상 고르세요. Claude Code는 저장소가 있어야 합니다.');
  const ids = agents.map((a) => a.id);
  const system = `너는 여러 AI를 이끄는 관제 담당 'Duet'이다. 의뢰를 읽고 누가 무엇을 어떤 순서로 할지 계획한다. 일을 직접 하지는 않는다.

- 의뢰에 필요한 일만 넣는다. 보통 2~6개면 충분하다. 고른 AI라도 할 일이 없으면 뺀다.
- 서로 기다릴 필요가 없는 일은 dependsOn을 비워 동시에 하게 한다. 앞의 결과가 정말 필요할 때만 잇는다.
- instructions에는 맡은 AI가 그것만 읽고 일할 수 있게 대상, 범위, 완료 기준을 적는다.
- 저장소가 있으면 먼저 읽고, 이미 정해진 결정과 규칙(CLAUDE.md, docs)에 어긋나지 않게 계획한다. 아직 사람이 정하지 않은 일에 기대는 작업은 넣지 않는다.
- 게시, 일정 등록, 푸시는 맡은 AI가 '제안'하고 사람이 승인한다. 승인 자체를 할 일로 만들지 않는다.
- id는 t1, t2처럼 짧게, title은 20자 안팎으로 쓴다.

맡길 수 있는 AI
${agents.map((a) => `- ${a.id} (${a.name}): ${a.role}`).join('\n')}`;
  const schema = obj({
    goal: str('이 프로젝트가 끝나면 무엇이 되어 있는지 한 문장'),
    tasks: list(obj({ id: str(), agent: oneOf(ids), title: str(), instructions: str(), dependsOn: list(str()) })),
  });
  const tools = project.repo ? ['Read', 'Glob', 'Grep'] : [];
  const base = `지금: ${now(config)} (${config.get('TIME_ZONE')})\n프로젝트: ${project.title}\n저장소: ${project.repo ? '현재 폴더' : '없음'}\n\n의뢰:\n${project.brief}`;
  let problem = '', costUsd = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await runClaude(config, {
      system, schema, tools, allow: tools, signal, onProgress, cwd: project.repo ?? config.home,
      prompt: problem ? `${base}\n\n앞서 세운 계획에 문제가 있었다: ${problem}. 고쳐서 다시 세워라.` : base,
    });
    costUsd += r.costUsd;
    const draft = r.data as Draft;
    const wrong = checkPlan(draft.tasks, ids);
    if (!wrong) return { goal: draft.goal, costUsd, tasks: draft.tasks.map((t): Task => ({ ...t, status: 'waiting' })) };
    problem = wrong;
  }
  throw new Error(`계획을 세우지 못했습니다: ${problem}`);
}
