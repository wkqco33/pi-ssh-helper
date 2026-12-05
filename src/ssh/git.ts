import { runLocalCommand } from 'pi-helper-core';
import { buildRemoteCommand, wrapContainer } from './command.ts';
import { defaultControlDirPath } from './config.ts';
import type { RemoteProfile } from './profile.ts';
import { containerOf, remoteRootOf, runSshCommand } from './transport.ts';

export interface GitState {
  head: string;
  branch: string;
  dirty: boolean;
}

export interface GitDriftReport {
  local: GitState | null;
  remote: GitState | null;
  inSync: boolean;
  reasons: string[];
}

const GIT_PROBE_SCRIPT = [
  'head=$(git rev-parse HEAD 2>/dev/null) || exit 1',
  'branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null) || branch=""',
  'dirty=$(git status --porcelain 2>/dev/null | head -n 1)',
  'printf "head=%s\\nbranch=%s\\ndirty=%s\\n" "$head" "$branch" "$([ -n "$dirty" ] && printf yes || printf no)"',
].join('; ');

/** Parses the key=value output of `GIT_PROBE_SCRIPT`; returns `null` when not a git repo. */
export function parseGitState(stdout: string): GitState | null {
  const values = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const sep = line.indexOf('=');
    if (sep <= 0) continue;
    values.set(line.slice(0, sep), line.slice(sep + 1).trim());
  }
  const head = values.get('head');
  if (!head) return null;
  return {
    head,
    branch: values.get('branch') ?? '',
    dirty: values.get('dirty') === 'yes',
  };
}

/** Summarizes commit, branch, and working-tree differences between local and remote. */
export function compareGitState(local: GitState | null, remote: GitState | null): GitDriftReport {
  const reasons: string[] = [];
  if (local === null) reasons.push('local directory is not a git repository');
  if (remote === null) reasons.push('remote workspace is not a git repository');
  if (local !== null && remote !== null) {
    if (local.head !== remote.head) {
      reasons.push(
        `HEAD differs (local ${local.head.slice(0, 8)} vs remote ${remote.head.slice(0, 8)})`,
      );
    }
    if (local.branch !== '' && remote.branch !== '' && local.branch !== remote.branch) {
      reasons.push(`branch differs (local ${local.branch} vs remote ${remote.branch})`);
    }
    if (local.dirty) reasons.push('local working tree has uncommitted changes');
    if (remote.dirty) reasons.push('remote working tree has uncommitted changes');
  }
  return {
    local,
    remote,
    inSync: local !== null && remote !== null && reasons.length === 0,
    reasons,
  };
}

/** Probes local and remote git state in parallel without mutating either side. */
export async function checkGitDrift(
  profile: RemoteProfile,
  localRoot: string,
  controlDir?: string,
  signal?: AbortSignal,
): Promise<GitDriftReport> {
  const dir = controlDir ?? defaultControlDirPath();
  const remoteRoot = remoteRootOf(profile);
  const container = containerOf(profile);
  const remoteCommand = container
    ? wrapContainer(GIT_PROBE_SCRIPT, remoteRoot, container)
    : buildRemoteCommand({
        cwd: remoteRoot,
        executable: 'sh',
        args: ['-c', GIT_PROBE_SCRIPT],
      });

  const [localRun, remoteRun] = await Promise.all([
    runLocalCommand('sh', ['-c', GIT_PROBE_SCRIPT], {
      cwd: localRoot,
      timeoutMs: 5_000,
      maxBytes: 4096,
      signal,
    }).catch(() => null),
    runSshCommand(profile, dir, remoteCommand, {
      timeoutMs: 5_000,
      maxBytes: 4096,
      signal,
    }).catch(() => null),
  ]);

  const local = localRun && localRun.code === 0 ? parseGitState(localRun.stdout) : null;
  const remote = remoteRun && remoteRun.code === 0 ? parseGitState(remoteRun.stdout) : null;
  return compareGitState(local, remote);
}
