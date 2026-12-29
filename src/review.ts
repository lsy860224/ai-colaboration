import { agentsOf, now, RULES } from './agents.ts';
import { runClaude } from './claude.ts';
import type { Config } from './config.ts';
import { list, obj, str } from './schema.ts';
import type { Project, Review } from './types.ts';

const MAX_DOC = 30_000;

/** 따로 일한 AI들의 결과를 맞대어 본다. 어긋난 점은 그 제안을 승인하는 카드에도 보인다. */
export async function makeReview(config: Config, project: Project, signal: AbortSignal, onProgress: (t: string) => void): Promise<Review & { costUsd: number }> {
  const names = new Map(agentsOf(config).map((a) => [a.id, a.name]));
  const open = project.actions.filter((a) => ['proposed', 'scheduled', 'failed'].includes(a.status));
  const system = `너는 여러 AI를 이끄는 관제 담당 'Duet'이다. 맡긴 일이 모두 끝났다. 결과를 맞대어 보고 사용자가 승인하기 전에 알아야 할 것만 정리한다. 일을 새로 하거나 문서를 다시 요약하지 않는다.

${RULES}

- conflicts: 결과끼리, 또는 결과와 승인 대기 내용이 서로 어긋나는 점. 날짜, 수치, 전제, 순서를 특히 본다. 어느 쪽이 맞는지 근거를 대고, 가릴 수 없으면 그렇다고 적는다. 그대로 승인하면 실제로 문제가 생기는 것만 고른다. 더 좋게 만들 의견이나 표현 차이는 넣지 않는다. 없으면 빈 목록.
- conflicts의 actions에는 이 문제 때문에 고치거나 미뤄야 하는 승인 대기 내용의 id만 넣는다.
- decisions: 사용자만 정할 수 있고 다음 일을 막고 있는 것. 급한 순서로 5개 이내.
- 각 항목은 두 문장 이내로, 문서를 읽지 않은 사람도 알 수 있게 쓴다. 내부 번호(t1 등)나 id는 글에 쓰지 않는다.`;
  const docs = project.tasks.map((t) => `<자료 제목="${t.title.replaceAll('"', "'")}" 맡은AI="${names.get(t.agent) ?? t.agent}">\n${(t.document ?? '').slice(0, MAX_DOC)}\n</자료>`);
  const asks = open.map((a) => `<승인대기 id="${a.id}" 종류="${a.kind}">\n${JSON.stringify(a.payload, null, 1)}\n</승인대기>`);
  const tools = project.repo ? ['Read', 'Glob', 'Grep'] : [];
  const r = await runClaude(config, {
    system, tools, allow: tools, signal, onProgress, cwd: project.worktree ?? project.repo ?? config.home,
    schema: obj({
      overview: str('무엇이 준비됐고 무엇이 남았는지 두 문장'),
      conflicts: list(obj({ text: str(), actions: list(str('승인 대기 내용의 id')) })),
      decisions: list(str()),
    }),
    prompt: `지금: ${now(config)} (${config.get('TIME_ZONE')})\n프로젝트: ${project.title}\n\n사용자가 쓴 의뢰:\n${project.brief}\n\n결과:\n${docs.join('\n\n')}\n\n승인 대기:\n${asks.join('\n\n') || '없음'}`,
  });
  const out = r.data as Review, ids = new Set(open.map((a) => a.id));
  return { overview: out.overview, decisions: out.decisions, conflicts: out.conflicts.map((c) => ({ text: c.text, actions: c.actions.filter((x) => ids.has(x)) })), costUsd: r.costUsd };
}
