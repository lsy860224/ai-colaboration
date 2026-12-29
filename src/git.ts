import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { UncertainError, type Payloads } from './types.ts';

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trimEnd();

export const rootOf = async (path: string) => {
  if (!existsSync(path)) throw new Error(`폴더가 없습니다: ${path}`);
  return git(path, 'rev-parse', '--show-toplevel').catch(() => { throw new Error(`Git 저장소가 아닙니다: ${path}`); });
};

export async function addWorktree(repo: string, dir: string, branch: string): Promise<string> {
  if (existsSync(dir)) return dir;
  const exists = await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false);
  await git(repo, 'worktree', 'add', ...(exists ? [dir, branch] : ['-b', branch, dir]));
  return dir;
}

const MAX_DIFF = 200_000;

export async function commitAll(dir: string, message: string): Promise<{ commit: string; diff: string } | null> {
  await git(dir, 'add', '-A');
  if (!await git(dir, 'status', '--porcelain')) return null;
  // 이름과 이메일을 정해 두지 않은 컴퓨터에서도 커밋되게 한다
  const hasName = await git(dir, 'config', 'user.email').then(() => true, () => false);
  await git(dir, ...(hasName ? [] : ['-c', 'user.name=Duet Hub', '-c', 'user.email=duet-hub@localhost']), 'commit', '-q', '-m', message.split('\n')[0]!.slice(0, 200) || 'Duet Hub 작업');
  const diff = await git(dir, 'show', '--stat', '--patch', '--format=', 'HEAD');
  return { commit: await git(dir, 'rev-parse', 'HEAD'), diff: diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n(길어서 앞부분만 보여 줍니다)` : diff };
}

export async function push(p: Payloads['git.push']): Promise<{ url?: string; externalId: string }> {
  const head = await git(p.repo, 'rev-parse', `refs/heads/${p.branch}`);
  if (head !== p.commit) throw new Error('승인한 뒤 브랜치가 바뀌었습니다. 새 커밋을 확인하고 다시 승인하세요.');
  try { await git(p.repo, 'push', 'origin', `${p.commit}:refs/heads/${p.branch}`); }
  catch (e) {
    const text = String((e as { stderr?: string }).stderr ?? e).trim();
    // 거절은 확실한 실패다. 그 밖의 끊김은 올라갔을 수 있으므로 원격을 보고 가른다
    const remote = await git(p.repo, 'ls-remote', 'origin', `refs/heads/${p.branch}`).catch(() => null);
    if (remote === null) throw new UncertainError(`푸시가 끊겼고 원격을 확인하지 못했습니다: ${text.slice(0, 200)}`);
    if (!remote.startsWith(p.commit)) throw new Error(`푸시하지 못했습니다: ${text.slice(0, 300)}`);
  }
  const remote = await git(p.repo, 'remote', 'get-url', 'origin');
  const m = remote.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return { externalId: p.commit, ...(m ? { url: `https://github.com/${m[1]}/tree/${p.branch}` } : {}) };
}
