import { runLocalCommand } from 'pi-helper-core';
import { defaultControlDirPath } from './config.ts';
import type { RemoteProfile } from './profile.ts';
import { remoteProbeCommand, runSshCommand } from './transport.ts';

export const ROS_ENV_KEYS = [
  'ROS_DOMAIN_ID',
  'RMW_IMPLEMENTATION',
  'CYCLONEDDS_URI',
  'ROS_LOCALHOST_ONLY',
  'ROS_AUTOMATIC_DISCOVERY_RANGE',
  'ROS_DISTRO',
] as const;

export interface RosSnapshot {
  env: Record<string, string>;
  ros2Available: boolean;
  topics: string[];
  nodes: string[];
}

export interface RosEnvMismatch {
  key: string;
  local: string;
  remote: string;
}

export interface RosGraphDiff {
  shared: string[];
  localOnly: string[];
  remoteOnly: string[];
}

export interface RosDiffReport {
  local: RosSnapshot;
  remote: RosSnapshot;
  envMismatches: RosEnvMismatch[];
  topics: RosGraphDiff;
  nodes: RosGraphDiff;
  findings: string[];
  suggestions: string[];
}

const TOPICS_START = '__PI_TOPICS_START__';
const TOPICS_END = '__PI_TOPICS_END__';
const NODES_START = '__PI_NODES_START__';
const NODES_END = '__PI_NODES_END__';

/** Builds a POSIX/bash-compatible script to snapshot ROS/DDS env and optional graph. */
export function buildRosDiffScript(includeGraph: boolean): string {
  const lines = ROS_ENV_KEYS.map((key) => `printf 'ENV:%s=%s\\n' ${key} "\${${key}-}"`);
  lines.push(
    'if command -v ros2 >/dev/null 2>&1; then printf "ROS2_AVAILABLE=yes\\n"; else printf "ROS2_AVAILABLE=no\\n"; fi',
  );
  if (includeGraph) {
    lines.push(
      [
        'if command -v ros2 >/dev/null 2>&1; then',
        `  printf '${TOPICS_START}\\n'`,
        '  ros2 topic list --no-daemon 2>/dev/null || true',
        `  printf '${TOPICS_END}\\n'`,
        `  printf '${NODES_START}\\n'`,
        '  ros2 node list --no-daemon 2>/dev/null || true',
        `  printf '${NODES_END}\\n'`,
        'fi',
      ].join('\n'),
    );
  }
  return lines.join('; ');
}

function collectSection(lines: string[], startMarker: string, endMarker: string): string[] {
  const start = lines.indexOf(startMarker);
  if (start === -1) return [];
  const end = lines.indexOf(endMarker, start + 1);
  if (end === -1) return [];
  const items = new Set<string>();
  for (let i = start + 1; i < end; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed !== '') items.add(trimmed);
  }
  return [...items].sort();
}

export function parseRosSnapshot(stdout: string): RosSnapshot {
  const lines = stdout.split(/\r?\n/);
  const env: Record<string, string> = {};
  let ros2Available = false;

  for (const line of lines) {
    if (line.startsWith('ENV:')) {
      const rest = line.slice(4);
      const sep = rest.indexOf('=');
      if (sep > 0) env[rest.slice(0, sep)] = rest.slice(sep + 1).trim();
    } else if (line.trim() === 'ROS2_AVAILABLE=yes') {
      ros2Available = true;
    }
  }

  return {
    env,
    ros2Available,
    topics: collectSection(lines, TOPICS_START, TOPICS_END),
    nodes: collectSection(lines, NODES_START, NODES_END),
  };
}

function diffSortedLists(
  localItems: readonly string[],
  remoteItems: readonly string[],
): RosGraphDiff {
  const localSet = new Set(localItems);
  const remoteSet = new Set(remoteItems);
  const shared: string[] = [];
  const localOnly: string[] = [];
  const remoteOnly: string[] = [];

  for (const item of localSet) {
    if (remoteSet.has(item)) shared.push(item);
    else localOnly.push(item);
  }
  for (const item of remoteSet) {
    if (!localSet.has(item)) remoteOnly.push(item);
  }
  return {
    shared: shared.sort(),
    localOnly: localOnly.sort(),
    remoteOnly: remoteOnly.sort(),
  };
}

export function diffRosSnapshots(local: RosSnapshot, remote: RosSnapshot): RosDiffReport {
  const envMismatches: RosEnvMismatch[] = [];
  for (const key of ROS_ENV_KEYS) {
    const localVal = local.env[key] ?? '';
    const remoteVal = remote.env[key] ?? '';
    if (localVal !== remoteVal) {
      envMismatches.push({ key, local: localVal, remote: remoteVal });
    }
  }

  const topics = diffSortedLists(local.topics, remote.topics);
  const nodes = diffSortedLists(local.nodes, remote.nodes);
  const findings: string[] = [];
  const suggestions: string[] = [];

  for (const mismatch of envMismatches) {
    findings.push(
      `${mismatch.key} mismatch: local=${JSON.stringify(mismatch.local || '(unset)')} vs remote=${JSON.stringify(mismatch.remote || '(unset)')}`,
    );
  }

  if (local.env.ROS_LOCALHOST_ONLY === '1' || remote.env.ROS_LOCALHOST_ONLY === '1') {
    findings.push(
      'ROS_LOCALHOST_ONLY=1 is set on at least one side, blocking cross-host DDS discovery',
    );
    suggestions.push(
      'Unset ROS_LOCALHOST_ONLY or set it to 0 on both machines for cross-host DDS.',
    );
  }

  if (envMismatches.some((m) => m.key === 'ROS_DOMAIN_ID')) {
    suggestions.push(
      'Align ROS_DOMAIN_ID on both sides so DDS participants can discover each other.',
    );
  }
  if (envMismatches.some((m) => m.key === 'RMW_IMPLEMENTATION')) {
    suggestions.push('Use a compatible RMW_IMPLEMENTATION on both local and remote hosts.');
  }
  if (!remote.ros2Available) {
    findings.push('ros2 CLI is not available on the remote target');
  }
  if (!local.ros2Available) {
    findings.push('ros2 CLI is not available in the local shell');
  }

  if (topics.localOnly.length > 0) {
    findings.push(`${topics.localOnly.length} topic(s) visible only locally`);
  }
  if (topics.remoteOnly.length > 0) {
    findings.push(`${topics.remoteOnly.length} topic(s) visible only remotely`);
  }
  if (nodes.localOnly.length > 0) {
    findings.push(`${nodes.localOnly.length} node(s) visible only locally`);
  }
  if (nodes.remoteOnly.length > 0) {
    findings.push(`${nodes.remoteOnly.length} node(s) visible only remotely`);
  }

  return { local, remote, envMismatches, topics, nodes, findings, suggestions };
}

export async function collectRosDiff(
  profile: RemoteProfile,
  localCwd: string,
  options: {
    includeGraph: boolean;
    timeoutMs: number;
    controlDir?: string;
    signal?: AbortSignal;
  },
): Promise<{
  report: RosDiffReport;
  remoteExitCode: number | null;
  remoteTimedOut: boolean;
  remoteCancelled: boolean;
  remoteStderr: string;
}> {
  const script = buildRosDiffScript(options.includeGraph);
  const controlDir = options.controlDir ?? defaultControlDirPath();
  const remoteCommand = remoteProbeCommand(profile, script);

  const [localRun, remoteRun] = await Promise.all([
    runLocalCommand('bash', ['-lc', script], {
      cwd: localCwd,
      timeoutMs: options.timeoutMs,
      maxBytes: 64 * 1024,
      signal: options.signal,
    }).catch(() => ({
      code: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      cancelled: false,
      truncated: false,
      durationMs: 0,
    })),
    runSshCommand(profile, controlDir, remoteCommand, {
      timeoutMs: options.timeoutMs,
      maxBytes: 64 * 1024,
      signal: options.signal,
    }),
  ]);

  const local = parseRosSnapshot(localRun.stdout);
  const remote = parseRosSnapshot(remoteRun.stdout);
  const report = diffRosSnapshots(local, remote);

  return {
    report,
    remoteExitCode: remoteRun.code,
    remoteTimedOut: remoteRun.timedOut,
    remoteCancelled: remoteRun.cancelled,
    remoteStderr: remoteRun.stderr,
  };
}
