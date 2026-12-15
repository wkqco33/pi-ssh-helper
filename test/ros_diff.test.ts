import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import extension from '../extensions/index.ts';
import { buildProfile } from '../src/ssh/profile.ts';
import { collectRosDiff, diffRosSnapshots, parseRosSnapshot } from '../src/ssh/ros_diff.ts';

test('parseRosSnapshot extracts ROS env vars, availability, topics, and nodes', () => {
  const snapshot = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=42',
      'ENV:RMW_IMPLEMENTATION=rmw_cyclonedds_cpp',
      'ENV:ROS_LOCALHOST_ONLY=0',
      'ENV:ROS_DISTRO=jazzy',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/scan',
      '/cmd_vel',
      '__PI_TOPICS_END__',
      '__PI_NODES_START__',
      '/nav2_controller',
      '__PI_NODES_END__',
    ].join('\n'),
  );
  assert.equal(snapshot.ros2Available, true);
  assert.equal(snapshot.env.ROS_DOMAIN_ID, '42');
  assert.deepEqual(snapshot.topics, ['/cmd_vel', '/scan']);
  assert.deepEqual(snapshot.nodes, ['/nav2_controller']);
});

test('diffRosSnapshots highlights domain mismatch, localhost isolation, and graph differences', () => {
  const local = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=0',
      'ENV:ROS_LOCALHOST_ONLY=1',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/tf',
      '/local_only',
      '__PI_TOPICS_END__',
    ].join('\n'),
  );
  const remote = parseRosSnapshot(
    [
      'ENV:ROS_DOMAIN_ID=42',
      'ENV:ROS_LOCALHOST_ONLY=0',
      'ROS2_AVAILABLE=yes',
      '__PI_TOPICS_START__',
      '/tf',
      '/scan',
      '__PI_TOPICS_END__',
    ].join('\n'),
  );
  const report = diffRosSnapshots(local, remote);
  assert.equal(report.envMismatches.length, 2);
  assert.deepEqual(report.topics, {
    shared: ['/tf'],
    localOnly: ['/local_only'],
    remoteOnly: ['/scan'],
  });
  assert.ok(report.findings.some((f) => f.includes('ROS_LOCALHOST_ONLY=1')));
  assert.ok(report.suggestions.some((s) => s.includes('ROS_DOMAIN_ID')));
});

const FAKE_SSH_SNAPSHOT = [
  '#!/bin/sh',
  'case " $* " in',
  '  *" -N -f "*) exit 0;;',
  'esac',
  'printf "ENV:ROS_DOMAIN_ID=42\\n"',
  'printf "ENV:RMW_IMPLEMENTATION=rmw_cyclonedds_cpp\\n"',
  'printf "ENV:ROS_LOCALHOST_ONLY=0\\n"',
  'printf "ENV:ROS_DISTRO=jazzy\\n"',
  'printf "ROS2_AVAILABLE=yes\\n"',
  'printf "__PI_TOPICS_START__\\n"',
  'printf "/scan\\n"',
  'printf "__PI_TOPICS_END__\\n"',
  'printf "__PI_NODES_START__\\n"',
  'printf "/nav\\n"',
  'printf "__PI_NODES_END__\\n"',
].join('\n');

interface LocalRosEnv {
  ROS_DOMAIN_ID: string;
  RMW_IMPLEMENTATION: string;
  ROS_LOCALHOST_ONLY: string;
  ROS_DISTRO: string;
}

function restoreEnv(names: readonly string[], saved: Map<string, string | undefined>): void {
  for (const name of names) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function saveEnv(names: readonly string[]): Map<string, string | undefined> {
  return new Map(names.map((name) => [name, process.env[name]]));
}

async function withFakeSsh(
  t: { after: (fn: () => Promise<void>) => void },
  script: string,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-ros-diff-'));
  const originalPath = process.env.PATH;
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  const originalControl = process.env.PI_SSH_HELPER_CONTROL_DIR;
  const originalSshConfig = process.env.PI_SSH_CONFIG;
  await writeFile(join(dir, 'ssh'), script, { mode: 0o755 });
  process.env.PATH = `${dir}:${originalPath ?? ''}`;
  process.env.PI_SSH_HELPER_CONTROL_DIR = join(dir, 'ctl');
  process.env.PI_SSH_CONFIG = join(dir, 'no-ssh-config');
  t.after(async () => {
    process.env.PATH = originalPath;
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    if (originalControl === undefined) delete process.env.PI_SSH_HELPER_CONTROL_DIR;
    else process.env.PI_SSH_HELPER_CONTROL_DIR = originalControl;
    if (originalSshConfig === undefined) delete process.env.PI_SSH_CONFIG;
    else process.env.PI_SSH_CONFIG = originalSshConfig;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('collectRosDiff snapshots local and remote sides and diffs them', async (t) => {
  const saved = saveEnv([
    'ROS_DOMAIN_ID',
    'RMW_IMPLEMENTATION',
    'ROS_LOCALHOST_ONLY',
    'ROS_DISTRO',
  ]);
  t.after(() => restoreEnv([...saved.keys()], saved));
  const localEnv: LocalRosEnv = {
    ROS_DOMAIN_ID: '7',
    RMW_IMPLEMENTATION: 'rmw_fastrtps_cpp',
    ROS_LOCALHOST_ONLY: '0',
    ROS_DISTRO: 'humble',
  };
  Object.assign(process.env, localEnv);
  const dir = await withFakeSsh(t, FAKE_SSH_SNAPSHOT);

  const profile = buildProfile('robot', { hostname: '127.0.0.1', remoteWorkspace: '/w' }, []);
  const outcome = await collectRosDiff(profile, dir, {
    includeGraph: true,
    timeoutMs: 5_000,
    controlDir: join(dir, 'control'),
  });

  assert.equal(outcome.remoteExitCode, 0);
  assert.equal(outcome.remoteTimedOut, false);
  assert.equal(outcome.report.local.env.ROS_DOMAIN_ID, '7');
  assert.equal(outcome.report.remote.env.ROS_DOMAIN_ID, '42');
  assert.deepEqual(
    outcome.report.envMismatches.map((mismatch) => mismatch.key),
    ['ROS_DOMAIN_ID', 'RMW_IMPLEMENTATION', 'ROS_DISTRO'],
  );
  assert.deepEqual(outcome.report.topics.remoteOnly, ['/scan']);
  assert.deepEqual(outcome.report.nodes.remoteOnly, ['/nav']);
});

function loadRosDiffTool() {
  const tools: Parameters<ExtensionAPI['registerTool']>[0][] = [];
  const pi = {
    registerTool: (tool: Parameters<ExtensionAPI['registerTool']>[0]) => tools.push(tool),
    registerCommand: () => undefined,
    on: () => undefined,
  } as unknown as ExtensionAPI;
  extension(pi);
  const tool = tools.find((entry) => entry.name === 'ssh_ros_diff');
  assert.ok(tool);
  return tool;
}

test('ssh_ros_diff runs local and remote snapshots through the tool envelope', async (t) => {
  const saved = saveEnv([
    'ROS_DOMAIN_ID',
    'RMW_IMPLEMENTATION',
    'ROS_LOCALHOST_ONLY',
    'ROS_DISTRO',
  ]);
  t.after(() => restoreEnv([...saved.keys()], saved));
  Object.assign(process.env, {
    ROS_DOMAIN_ID: '7',
    RMW_IMPLEMENTATION: 'rmw_fastrtps_cpp',
    ROS_LOCALHOST_ONLY: '0',
    ROS_DISTRO: 'humble',
  });
  const dir = await withFakeSsh(t, FAKE_SSH_SNAPSHOT);
  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({ hosts: { robot: { hostname: '127.0.0.1', remoteWorkspace: '/w' } } }),
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;

  const tool = loadRosDiffTool();
  const outcome = await tool.execute(
    'test-call',
    { host: 'robot' } as never,
    undefined,
    undefined,
    {
      cwd: dir,
      ui: { notify: () => undefined, setStatus: () => undefined },
    } as unknown as ExtensionToolContext,
  );
  const details = outcome as unknown as {
    details: {
      ok: boolean;
      data: { alias: string; remote: { env: Record<string, string> } };
      warnings: { code: string }[];
    };
  };
  assert.equal(details.details.ok, true);
  assert.equal(details.details.data.alias, 'robot');
  assert.equal(details.details.data.remote.env.ROS_DOMAIN_ID, '42');
  assert.ok(details.details.warnings.some((warning) => warning.code === 'ROS_DDS_DIFF'));
});

test('ssh_ros_diff reports a running container probe failure as unreachable', async (t) => {
  const fakeSsh = [
    '#!/bin/sh',
    'case " $* " in',
    '  *" -N -f "*) exit 0;;',
    '  *" docker inspect "*) printf "running\\n"; exit 0;;',
    'esac',
    'printf "ros2: not found\\n" >&2',
    'exit 1',
  ].join('\n');
  const dir = await withFakeSsh(t, fakeSsh);
  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({
      hosts: {
        robot: {
          hostname: '127.0.0.1',
          remoteWorkspace: '/w',
          container: 'cloi-robo-claw',
          containerWorkdir: '/ws',
        },
      },
    }),
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;

  const tool = loadRosDiffTool();
  const outcome = await tool.execute(
    'test-call',
    { host: 'robot' } as never,
    undefined,
    undefined,
    {
      cwd: dir,
      ui: { notify: () => undefined, setStatus: () => undefined },
    } as unknown as ExtensionToolContext,
  );
  const details = (outcome as unknown as { details: { ok: boolean; errors: { code: string }[] } })
    .details;
  assert.equal(details.ok, false);
  assert.equal(details.errors[0].code, 'SSH_UNREACHABLE');
});
