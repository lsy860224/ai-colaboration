import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { agentsOf, runTask, saveDocument } from './agents.ts';
import type { Config } from './config.ts';
import { writeJson } from './config.ts';
import { perform } from './connector.ts';
import * as git from './git.ts';
import { postInstagram, postThreads } from './meta.ts';
import { checkPayload, hashOf } from './payload.ts';
import { makePlan } from './planner.ts';
import { makeReview } from './review.ts';
import { UncertainError, type Action, type ActionKind, type LogEntry, type Payloads, type Project, type Task } from './types.ts';

type Done = { externalId?: string; url?: string };
export type Executors = { [K in ActionKind]: (payload: Payloads[K]) => Promise<Done> };

export const executors = (config: Config): Executors => ({
  'threads.post': (p) => postThreads(config, p),
  'instagram.post': (p) => postInstagram(config, p),
  'calendar.create': (p) => perform(config, 'calendar.create', p),
  'gmail.draft': (p) => perform(config, 'gmail.draft', p),
  'notion.handoff': (p) => perform(config, 'notion.handoff', p),
  'git.push': (p) => git.push(p),
});

/** 사용자가 고칠 수 있는 잘못. 화면에 그대로 보여 준다. */
export class UserError extends Error {}

const MAX_PARALLEL = 3;
/** 앱이 꺼져 있어 놓친 예약은 이 시간이 지나면 올리지 않고 다시 묻는다. */
const LATE_LIMIT = 30 * 60_000;
const id = () => randomBytes(4).toString('hex');

export class Hub extends EventEmitter {
  readonly projects = new Map<string, Project>();
  private running = new Map<string, AbortController>();
  private dir: string;
  readonly config: Config;
  private exec: Executors;

  constructor(config: Config, exec = executors(config)) {
    super();
    this.config = config;
    this.exec = exec;
    this.dir = join(config.home, 'projects');
    mkdirSync(this.dir, { recursive: true });
    for (const f of readdirSync(this.dir).filter((n) => n.endsWith('.json'))) this.recover(JSON.parse(readFileSync(join(this.dir, f), 'utf8')));
  }

  /** 일하던 중에 앱이 꺼졌다면, 끝났다고도 안 했다고도 말하지 않는다. */
  private recover(p: Project) {
    for (const t of p.tasks) if (t.status === 'running') { t.status = 'stopped'; t.error = '앱이 꺼져 중단됐습니다'; delete t.progress; }
    for (const a of p.actions) if (a.status === 'running') { a.status = 'unknown'; a.error = '보내는 중에 앱이 꺼졌습니다. 실제로 나갔는지 확인하세요.'; }
    if (p.status === 'planning') { p.status = 'failed'; p.error = '계획을 세우는 중에 앱이 꺼졌습니다'; }
    if (p.status === 'running' || p.status === 'reviewing') p.status = 'idle';
    this.projects.set(p.id, p);
    this.save(p);
  }

  private save(p: Project) {
    writeJson(join(this.dir, `${p.id}.json`), p);
    this.emit('change', p.id);
  }

  private log(p: Project, text: string, tone?: LogEntry['tone']) {
    p.log.push({ at: new Date().toISOString(), text, ...(tone ? { tone } : {}) });
  }

  get(pid: string): Project {
    const p = this.projects.get(pid);
    if (!p) throw new UserError('프로젝트를 찾지 못했습니다');
    return p;
  }
  private task(p: Project, tid: string): Task {
    const t = p.tasks.find((x) => x.id === tid);
    if (!t) throw new UserError('할 일을 찾지 못했습니다');
    return t;
  }
  private action(p: Project, aid: string): Action {
    const a = p.actions.find((x) => x.id === aid);
    if (!a) throw new UserError('승인할 내용을 찾지 못했습니다');
    return a;
  }

  async create(input: { title: string; brief: string; repo?: string; agents: string[] }): Promise<Project> {
    if (!input.title?.trim() || !input.brief?.trim()) throw new UserError('이름과 의뢰 내용을 적어 주세요');
    const known = agentsOf(this.config).map((a) => a.id);
    const agents = (input.agents ?? []).filter((a) => known.includes(a));
    if (!agents.length) throw new UserError('함께할 AI를 하나 이상 고르세요');
    let repo: string | undefined;
    if (input.repo?.trim()) repo = await git.rootOf(input.repo.trim()).catch((e) => { throw new UserError(e.message); });
    const p: Project = { id: id(), title: input.title.trim(), brief: input.brief.trim(), ...(repo ? { repo } : {}), agents, status: 'planning', createdAt: new Date().toISOString(), tasks: [], actions: [], log: [] };
    this.projects.set(p.id, p);
    this.plan(p.id);
    return p;
  }

  plan(pid: string) {
    const p = this.get(pid);
    if (this.running.has(pid)) throw new UserError('이미 일하는 중입니다');
    if (p.tasks.some((t) => t.status !== 'waiting')) throw new UserError('시작한 뒤에는 계획을 새로 세울 수 없습니다');
    const stop = new AbortController();
    this.running.set(pid, stop);
    p.status = 'planning';
    delete p.error;
    this.log(p, 'Duet이 계획을 세우기 시작했습니다');
    this.save(p);
    makePlan(this.config, p, stop.signal, (t) => this.emit('progress', pid, 'plan', t)).then((plan) => {
      p.goal = plan.goal;
      p.tasks = plan.tasks;
      p.planCostUsd = (p.planCostUsd ?? 0) + plan.costUsd;
      p.status = 'planned';
      this.log(p, `할 일 ${plan.tasks.length}개로 계획을 세웠습니다`);
    }, (e: Error) => {
      p.status = 'failed';
      p.error = e.message;
      this.log(p, `계획을 세우지 못했습니다: ${e.message}`, 'warn');
    }).finally(() => { this.running.delete(pid); this.save(p); });
  }

  removeTask(pid: string, tid: string) {
    const p = this.get(pid);
    if (p.status !== 'planned') throw new UserError('시작하기 전에만 뺄 수 있습니다');
    const gone = this.task(p, tid);
    p.tasks = p.tasks.filter((t) => t !== gone);
    for (const t of p.tasks) if (t.dependsOn.includes(tid)) t.dependsOn = [...new Set([...t.dependsOn.filter((d) => d !== tid), ...gone.dependsOn])];
    this.log(p, `'${gone.title}'을(를) 계획에서 뺐습니다`);
    this.save(p);
  }

  /** 준비된 일부터 동시에 시작한다. 하나가 실패하면 그 결과를 기다리는 일만 멈춰 있고 나머지는 계속한다. */
  start(pid: string) {
    const p = this.get(pid);
    if (this.running.has(pid)) throw new UserError('이미 일하는 중입니다');
    if (!p.tasks.length) throw new UserError('할 일이 없습니다');
    for (const t of p.tasks) if (t.status === 'stopped') t.status = 'waiting';
    const stop = new AbortController();
    this.running.set(pid, stop);
    p.status = 'running';
    delete p.review;
    this.save(p);
    this.loop(p, stop).then(() => this.compare(p, stop.signal)).finally(() => {
      this.running.delete(pid);
      p.status = 'idle';
      const left = p.tasks.filter((t) => t.status !== 'done').length;
      const ask = p.actions.filter((a) => a.status === 'proposed').length;
      this.log(p, left ? `멈췄습니다. 끝나지 않은 일 ${left}개` : ask ? `맡은 일을 모두 마쳤습니다. 승인을 기다리는 내용 ${ask}개` : '맡은 일을 모두 마쳤습니다', left ? 'warn' : 'good');
      this.save(p);
    });
  }

  /** 결과가 둘 이상이면 서로 어긋나지 않는지 본다. 이 정리가 안 돼도 앞의 결과는 그대로 쓸 수 있다. */
  private async compare(p: Project, signal: AbortSignal) {
    if (signal.aborted || p.tasks.length < 2 || p.tasks.some((t) => t.status !== 'done')) return;
    p.status = 'reviewing';
    this.save(p);
    try {
      const { costUsd, ...review } = await makeReview(this.config, p, signal, (t) => this.emit('progress', p.id, 'review', t));
      p.review = review;
      p.reviewCostUsd = (p.reviewCostUsd ?? 0) + costUsd;
      this.log(p, `Duet이 결과를 맞대어 봤습니다. 어긋난 점 ${review.conflicts.length}개, 정할 것 ${review.decisions.length}개`);
    } catch (e) { this.log(p, `Duet이 결과를 정리하지 못했습니다: ${signal.aborted ? '중지했습니다' : (e as Error).message}`, 'warn'); }
  }

  review(pid: string) {
    const p = this.get(pid);
    if (this.running.has(pid)) throw new UserError('이미 일하는 중입니다');
    const stop = new AbortController();
    this.running.set(pid, stop);
    this.compare(p, stop.signal).finally(() => { this.running.delete(pid); p.status = 'idle'; this.save(p); });
  }

  stop(pid: string) { this.running.get(pid)?.abort(); }
  isRunning(pid: string) { return this.running.has(pid); }

  private async loop(p: Project, stop: AbortController) {
    const active = new Map<string, Promise<void>>();
    for (;;) {
      if (!stop.signal.aborted) {
        for (const t of p.tasks) {
          if (active.size >= MAX_PARALLEL) break;
          if (t.status !== 'waiting' || !t.dependsOn.every((d) => p.tasks.find((x) => x.id === d)?.status === 'done')) continue;
          // 개발 작업은 같은 작업 트리를 쓰므로 하나씩 한다
          if (t.agent === 'code' && p.tasks.some((x) => x.agent === 'code' && active.has(x.id))) continue;
          active.set(t.id, this.work(p, t, stop.signal).finally(() => active.delete(t.id)));
        }
      }
      if (!active.size) return;
      await Promise.race(active.values());
    }
  }

  private async work(p: Project, t: Task, signal: AbortSignal) {
    const agent = agentsOf(this.config).find((a) => a.id === t.agent);
    t.status = 'running';
    t.startedAt = new Date().toISOString();
    delete t.error;
    delete t.endedAt;
    this.log(p, `${agent?.name ?? t.agent}이(가) '${t.title}'을(를) 시작했습니다`);
    this.save(p);
    try {
      if (!agent) throw new Error('이 AI의 연결이 지워졌습니다');
      const r = await runTask(this.config, agent, p, t, signal, (text) => { t.progress = text; this.emit('progress', p.id, t.id, text); });
      Object.assign(t, { status: 'done', summary: r.summary, document: r.document, ranBy: r.ranBy, substitute: r.substitute, costUsd: (t.costUsd ?? 0) + r.costUsd, ...(r.diff ? { diff: r.diff } : {}) });
      t.file = saveDocument(this.config, p, t);
      for (const a of r.actions) this.propose(p, t, a.kind, a.payload);
      this.log(p, `'${t.title}'을(를) 마쳤습니다${r.substitute ? ` (${agent.name} 키가 없어 Claude가 대신했습니다)` : ''}`, 'good');
    } catch (e) {
      t.status = signal.aborted ? 'stopped' : 'failed';
      t.error = signal.aborted ? '중지했습니다' : (e as Error).message;
      this.log(p, `'${t.title}'을(를) 마치지 못했습니다: ${t.error}`, 'warn');
    }
    delete t.progress;
    t.endedAt = new Date().toISOString();
    this.save(p);
  }

  private propose(p: Project, t: Task, kind: ActionKind, payload: Payloads[ActionKind]) {
    // 같은 일을 다시 했거나 같은 브랜치에 새 커밋이 생겼으면, 아직 승인하지 않은 앞의 제안은 낡은 것이다
    for (const old of p.actions) {
      const stale = kind === 'git.push' && old.kind === 'git.push' && (old.payload as Payloads['git.push']).branch === (payload as Payloads['git.push']).branch;
      if (stale && ['proposed', 'failed'].includes(old.status)) { old.status = 'rejected'; old.note = '새 커밋으로 바뀌었습니다'; }
    }
    const error = checkPayload(kind, payload);
    p.actions.push({ id: id(), taskId: t.id, kind, payload, hash: hashOf(kind, payload), status: 'proposed', ...(error ? { error } : {}) });
  }

  retry(pid: string, tid: string, note?: string) {
    const p = this.get(pid), t = this.task(p, tid);
    if (this.running.has(pid)) throw new UserError('일하는 중에는 다시 시킬 수 없습니다. 먼저 중지하세요');
    if (p.status === 'planned') throw new UserError("먼저 '시작'을 누르세요");
    const again = new Set([tid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const x of p.tasks) if (!again.has(x.id) && x.dependsOn.some((d) => again.has(d))) { again.add(x.id); grew = true; }
    }
    if (note?.trim()) {
      t.redo = { notes: [...(t.redo?.notes ?? []), note.trim()], document: t.document ?? '',
        actions: p.actions.filter((a) => a.taskId === tid && a.kind !== 'git.push' && ['proposed', 'scheduled', 'failed'].includes(a.status)).map(({ kind, payload }) => ({ kind, payload })) };
    }
    for (const a of p.actions) if (again.has(a.taskId) && ['proposed', 'scheduled', 'failed'].includes(a.status)) { a.status = 'rejected'; a.note = '일을 다시 시켜 바뀌었습니다'; }
    for (const x of p.tasks) if (again.has(x.id)) x.status = 'waiting';
    this.start(pid);
  }

  edit(pid: string, aid: string, payload: unknown) {
    const p = this.get(pid), a = this.action(p, aid);
    if (!['proposed', 'scheduled', 'failed'].includes(a.status)) throw new UserError('이미 처리한 내용은 고칠 수 없습니다');
    if (a.kind === 'git.push') throw new UserError('푸시할 커밋은 여기서 고칠 수 없습니다');
    const wrong = checkPayload(a.kind, payload);
    if (wrong) throw new UserError(wrong);
    a.payload = payload as Action['payload'];
    a.hash = hashOf(a.kind, payload);
    a.status = 'proposed';
    delete a.approvedHash; delete a.approvedAt; delete a.scheduledAt; delete a.error;
    if (p.review) {
      p.review.conflicts = p.review.conflicts.filter((c) => c.actions.join() !== aid);
      for (const c of p.review.conflicts) c.actions = c.actions.filter((x) => x !== aid);
    }
    this.save(p);
  }

  /** 화면에서 본 내용(hash)과 지금 내용이 같을 때만 승인한다. */
  approve(pid: string, aid: string, hash: string, scheduledAt?: string) {
    const p = this.get(pid), a = this.action(p, aid);
    if (!['proposed', 'failed'].includes(a.status)) throw new UserError('이미 처리한 내용입니다');
    if (hash !== a.hash || hashOf(a.kind, a.payload) !== a.hash) throw new UserError('보고 있던 내용이 바뀌었습니다. 다시 확인하고 승인하세요');
    const wrong = checkPayload(a.kind, a.payload);
    if (wrong) throw new UserError(wrong);
    const due = scheduledAt ? Date.parse(scheduledAt) : NaN;
    if (scheduledAt && !(due > Date.now())) throw new UserError('예약 시각은 지금보다 뒤여야 합니다');
    a.approvedHash = hash;
    a.approvedAt = new Date().toISOString();
    delete a.error;
    if (scheduledAt) {
      a.status = 'scheduled';
      a.scheduledAt = new Date(due).toISOString();
      this.log(p, '승인하고 예약했습니다');
      this.save(p);
      return Promise.resolve();
    }
    return this.execute(p, a);
  }

  private async execute(p: Project, a: Action) {
    if (a.approvedHash !== hashOf(a.kind, a.payload)) throw new Error('승인하지 않은 내용은 내보내지 않습니다');
    // 보내기 전에 먼저 적어 둔다. 여기서 꺼지면 다음 실행 때 '확인 필요'가 된다
    a.status = 'running';
    this.log(p, `승인한 내용을 내보냅니다: ${a.kind}`);
    this.save(p);
    try {
      const r = await (this.exec[a.kind] as (x: unknown) => Promise<Done>)(a.payload);
      Object.assign(a, r, { status: 'done', doneAt: new Date().toISOString() });
      this.log(p, `내보냈습니다: ${r.url ?? r.externalId ?? a.kind}`, 'good');
    } catch (e) {
      a.status = e instanceof UncertainError ? 'unknown' : 'failed';
      a.error = (e as Error).message;
      this.log(p, `내보내지 못했습니다: ${a.error}`, 'warn');
    }
    this.save(p);
  }

  reject(pid: string, aid: string) {
    const p = this.get(pid), a = this.action(p, aid);
    if (!['proposed', 'scheduled', 'failed'].includes(a.status)) throw new UserError('이미 처리한 내용입니다');
    a.status = 'rejected';
    delete a.approvedHash; delete a.scheduledAt;
    this.log(p, '제안을 쓰지 않기로 했습니다');
    this.save(p);
  }

  /** 사용자가 Threads나 캘린더를 직접 열어 처리했다고 적는다. 앱은 아무것도 내보내지 않는다. */
  manual(pid: string, aid: string, url?: string) {
    const p = this.get(pid), a = this.action(p, aid);
    if (!['proposed', 'failed'].includes(a.status)) throw new UserError('이미 처리한 내용입니다');
    if (url && !/^https:\/\/\S+$/.test(url)) throw new UserError('주소는 https로 시작해야 합니다');
    Object.assign(a, { status: 'done', doneAt: new Date().toISOString(), note: '직접 처리함', ...(url ? { url } : {}) });
    delete a.error;
    this.log(p, `직접 처리했다고 적었습니다${url ? `: ${url}` : ''}`, 'good');
    this.save(p);
  }

  /** 나갔는지 모르는 것은 사람이 확인한 대로 정리한다. */
  settle(pid: string, aid: string, sent: boolean, url?: string) {
    const p = this.get(pid), a = this.action(p, aid);
    if (a.status !== 'unknown') throw new UserError('확인이 필요한 내용이 아닙니다');
    delete a.error;
    if (sent) { a.status = 'done'; a.doneAt = new Date().toISOString(); if (url && /^https:\/\//.test(url)) a.url = url; }
    else { a.status = 'proposed'; delete a.approvedHash; }
    this.log(p, sent ? '나간 것을 확인했습니다' : '나가지 않은 것을 확인했습니다. 다시 승인할 수 있습니다');
    this.save(p);
  }

  /** 예약한 시각이 된 것을 내보낸다. 서버가 30초마다 부른다. */
  async tick(at = Date.now()) {
    for (const p of this.projects.values()) for (const a of p.actions) {
      if (a.status !== 'scheduled' || !a.scheduledAt) continue;
      const late = at - Date.parse(a.scheduledAt);
      if (late < 0) continue;
      delete a.scheduledAt;
      if (late > LATE_LIMIT) {
        a.status = 'proposed';
        delete a.approvedHash;
        a.error = '앱이 꺼져 있어 예약 시각을 놓쳤습니다. 지금 올릴지 다시 정하세요';
        this.log(p, a.error, 'warn');
        this.save(p);
      } else await this.execute(p, a);
    }
  }

  remove(pid: string) {
    const p = this.get(pid);
    if (this.running.has(pid)) throw new UserError('먼저 중지하세요');
    if (p.actions.some((a) => a.status === 'running')) throw new UserError('내보내는 중에는 지울 수 없습니다');
    this.projects.delete(pid);
    rmSync(join(this.dir, `${pid}.json`));
    this.emit('change', pid);
  }
}
