import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface CustomAgent { id: string; name: string; role: string; baseUrl: string; model: string; keyName: string }

/** 화면에서 넣을 수 있는 값. secret은 화면으로 다시 내보내지 않는다. */
export const FIELDS = {
  CLAUDE_MODEL: { secret: false },
  META_MODEL_API_KEY: { secret: true },
  META_MODEL: { secret: false },
  GEMINI_API_KEY: { secret: true },
  GEMINI_MODEL: { secret: false },
  THREADS_ACCESS_TOKEN: { secret: true },
  INSTAGRAM_ACCESS_TOKEN: { secret: true },
  NOTION_PIPELINE_URL: { secret: false },
  OUTPUT_DIR: { secret: false },
  TIME_ZONE: { secret: false },
} as const;
export type Field = keyof typeof FIELDS;

const DEFAULTS: Partial<Record<Field, string>> = {
  META_MODEL: 'muse-spark-1.3',
  GEMINI_MODEL: 'gemini-flash-latest',
  TIME_ZONE: Intl.DateTimeFormat().resolvedOptions().timeZone === 'UTC' ? 'Asia/Seoul' : Intl.DateTimeFormat().resolvedOptions().timeZone,
};

interface Saved { values: Record<string, string>; savedAt: Record<string, string>; agents: CustomAgent[]; accessKey?: string }

export class Config {
  readonly home: string;
  private saved: Saved = { values: {}, savedAt: {}, agents: [] };

  constructor(home = process.env.DUET_HOME || join(homedir(), '.duet-hub')) {
    this.home = home;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (existsSync(this.file)) this.saved = { ...this.saved, ...JSON.parse(readFileSync(this.file, 'utf8')) };
  }

  get file() { return join(this.home, 'settings.json'); }
  get outputDir() { return this.get('OUTPUT_DIR') || join(this.home, 'output'); }
  get agents() { return this.saved.agents; }

  /** 환경 변수가 화면에서 넣은 값보다 앞선다. */
  get(name: string): string { return process.env[name] || this.saved.values[name] || DEFAULTS[name as Field] || ''; }
  fromEnv(name: string) { return !!process.env[name]; }
  savedAt(name: string) { return this.saved.savedAt[name]; }

  set(name: string, value: string) {
    if (value) { this.saved.values[name] = value; this.saved.savedAt[name] = new Date().toISOString(); }
    else { delete this.saved.values[name]; delete this.saved.savedAt[name]; }
    this.write();
  }

  saveAgent(agent: CustomAgent, key?: string) {
    this.saved.agents = [...this.saved.agents.filter((a) => a.id !== agent.id), agent];
    if (key) this.set(agent.keyName, key); else this.write();
  }

  removeAgent(id: string) {
    const agent = this.saved.agents.find((a) => a.id === id);
    this.saved.agents = this.saved.agents.filter((a) => a.id !== id);
    if (agent) this.set(agent.keyName, '');
  }

  accessKey(make: () => string) {
    if (!this.saved.accessKey) { this.saved.accessKey = make(); this.write(); }
    return this.saved.accessKey;
  }

  /** AI가 돌리는 프로세스에는 게시용 토큰을 넘기지 않는다. */
  childEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const [name, f] of Object.entries(FIELDS)) if (f.secret) delete env[name];
    for (const a of this.saved.agents) delete env[a.keyName];
    return env;
  }

  private write() { writeJson(this.file, this.saved); chmodSync(this.file, 0o600); }
}

/** 쓰다가 꺼져도 이전 파일이 남도록 옆에 쓰고 바꿔 끼운다. */
export function writeJson(file: string, value: unknown) {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
