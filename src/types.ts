export const ACTION_KINDS = ['threads.post', 'instagram.post', 'calendar.create', 'gmail.draft', 'notion.handoff', 'git.push'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export interface Media { type: 'IMAGE' | 'VIDEO'; url: string }

export interface Payloads {
  'threads.post': { text: string; media: Media[] };
  'instagram.post': { caption: string; format: 'FEED' | 'REELS' | 'STORIES'; media: Media[] };
  'calendar.create': { title: string; start: string; end: string; allDay: boolean; description: string; timeZone: string };
  'gmail.draft': { to: string[]; subject: string; body: string };
  'notion.handoff': { title: string; format: string; date: string; brief: string };
  'git.push': { repo: string; branch: string; commit: string };
}

export type TaskStatus = 'waiting' | 'running' | 'done' | 'failed' | 'stopped';

export interface Task {
  id: string;
  agent: string;
  title: string;
  instructions: string;
  dependsOn: string[];
  status: TaskStatus;
  /** 실제로 일한 쪽. 키가 없어 Claude가 대신했으면 substitute가 true다. */
  ranBy?: string;
  substitute?: boolean;
  progress?: string;
  /** 다시 시키면서 사용자가 고쳐 달라고 한 점과 그때의 결과 */
  redo?: { notes: string[]; document: string; actions: unknown[] };
  summary?: string;
  document?: string;
  file?: string;
  diff?: string;
  error?: string;
  costUsd?: number;
  startedAt?: string;
  endedAt?: string;
}

/**
 * proposed  승인을 기다림
 * scheduled 승인됐고 정한 시각을 기다림
 * running   밖으로 보내는 중
 * unknown   보냈는지 확실하지 않음. 두 번 올라가지 않도록 사람이 확인할 때까지 멈춘다
 */
export type ActionStatus = 'proposed' | 'scheduled' | 'running' | 'done' | 'failed' | 'unknown' | 'rejected';

export interface Action {
  id: string;
  taskId: string;
  kind: ActionKind;
  payload: Payloads[ActionKind];
  hash: string;
  status: ActionStatus;
  approvedHash?: string;
  approvedAt?: string;
  scheduledAt?: string;
  url?: string;
  externalId?: string;
  note?: string;
  error?: string;
  doneAt?: string;
}

export interface LogEntry { at: string; text: string; tone?: 'warn' | 'good' }

export interface Review {
  overview: string;
  conflicts: { text: string; actions: string[] }[];
  decisions: string[];
}

export interface Project {
  id: string;
  title: string;
  brief: string;
  repo?: string;
  agents: string[];
  status: 'planning' | 'planned' | 'running' | 'reviewing' | 'idle' | 'failed';
  goal?: string;
  error?: string;
  planCostUsd?: number;
  worktree?: string;
  branch?: string;
  createdAt: string;
  tasks: Task[];
  actions: Action[];
  review?: Review;
  reviewCostUsd?: number;
  log: LogEntry[];
}

/** 밖으로 나갔는지 알 수 없는 실패. 자동으로 다시 시도하면 안 된다. */
export class UncertainError extends Error {}
