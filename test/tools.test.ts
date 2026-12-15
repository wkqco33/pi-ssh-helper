import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionToolContext } from '@earendil-works/pi-coding-agent';
import extension from '../extensions/index.ts';
import { activateRemote, deactivateRemote } from '../src/session.ts';
import { buildProfile } from '../src/ssh/profile.ts';

type RegisteredTool = Parameters<ExtensionAPI['registerTool']>[0];
type RegisteredCommand = Parameters<ExtensionAPI['registerCommand']>[1];

interface Harness {
  tools: RegisteredTool[];
  commands: { name: string; options: RegisteredCommand }[];
  events: string[];
}

function loadExtension(): Harness {
  const harness: Harness = { tools: [], commands: [], events: [] };
  const pi = {
    registerTool: (tool: RegisteredTool) => harness.tools.push(tool),
    registerCommand: (name: string, options: RegisteredCommand) =>
      harness.commands.push({ name, options }),
    on: (event: string) => harness.events.push(event),
  } as unknown as ExtensionAPI;
  extension(pi);
  return harness;
}

function toolContext(cwd: string): ExtensionToolContext {
  return {
    cwd,
    ui: { notify: () => undefined, setStatus: () => undefined },
  } as unknown as ExtensionToolContext;
}

async function callTool(
  tool: RegisteredTool,
  params: unknown,
  cwd: string,
): Promise<{ content: { text: string }[]; details: Record<string, unknown> }> {
  const output = await tool.execute(
    'test-call',
    params as never,
    undefined,
    undefined,
    toolContext(cwd),
  );
  return output as unknown as { content: { text: string }[]; details: Record<string, unknown> };
}

test('the extension registers its four tools, its command, and the shutdown hook', () => {
  const { tools, commands, events } = loadExtension();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    'ssh_detect_capabilities',
    'ssh_exec',
    'ssh_host_status',
    'ssh_ros_diff',
  ]);
  assert.deepEqual(
    commands.map((command) => command.name),
    ['ssh-remote', 'helper-doctor'],
  );
  assert.ok(events.includes('session_shutdown'));
  assert.deepEqual(
    tools
      .filter((tool) => tool.annotations?.readOnlyHint === true)
      .map((tool) => tool.name)
      .sort(),
    ['ssh_detect_capabilities', 'ssh_host_status', 'ssh_ros_diff'],
  );
});

test('a mutating remote command is refused before ssh is ever spawned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-tools-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  try {
    const configPath = join(dir, 'ssh-helper.json');
    await writeFile(
      configPath,
      JSON.stringify({
        hosts: {
          robot: { hostname: '127.0.0.1', remoteWorkspace: '/home/robot/ws', allowMutating: false },
        },
      }),
    );
    process.env.PI_SSH_HELPER_CONFIG = configPath;

    const { tools } = loadExtension();
    const exec = tools.find((tool) => tool.name === 'ssh_exec');
    assert.ok(exec);

    // PATH points at an empty directory: any attempt to spawn ssh would fail
    // loudly rather than silently reaching a real host.
    const originalPath = process.env.PATH;
    process.env.PATH = dir;
    try {
      const output = await callTool(exec, { host: 'robot', command: 'rm -rf build' }, dir);
      const details = output.details as {
        ok: boolean;
        errors: { code: string }[];
        data: { risk: string };
      };
      assert.equal(details.ok, false);
      assert.equal(details.data.risk, 'irreversible');
      assert.equal(details.errors[0].code, 'SSH_MUTATION_NOT_ALLOWED');
    } finally {
      process.env.PATH = originalPath;
    }
  } finally {
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a host that is not configured is reported as a config problem, not as a command failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-tools-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  try {
    process.env.PI_SSH_HELPER_CONFIG = join(dir, 'absent.json');
    const { tools } = loadExtension();
    const status = tools.find((tool) => tool.name === 'ssh_host_status');
    assert.ok(status);

    const output = await callTool(status, {}, dir);
    const details = output.details as { ok: boolean; errors: { code: string }[] };
    assert.equal(details.ok, false);
    assert.equal(details.errors[0].code, 'SSH_CONFIG_INVALID');
  } finally {
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a timeout beyond the cap is refused before ssh is spawned', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-tools-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  try {
    const configPath = join(dir, 'ssh-helper.json');
    await writeFile(
      configPath,
      JSON.stringify({
        hosts: { robot: { hostname: '127.0.0.1', remoteWorkspace: '/home/robot/ws' } },
      }),
    );
    process.env.PI_SSH_HELPER_CONFIG = configPath;

    const { tools } = loadExtension();
    const exec = tools.find((tool) => tool.name === 'ssh_exec');
    assert.ok(exec);

    const originalPath = process.env.PATH;
    process.env.PATH = dir;
    try {
      const output = await callTool(
        exec,
        { host: 'robot', command: 'true', timeoutSeconds: 601 },
        dir,
      );
      const details = output.details as { ok: boolean; errors: { code: string }[] };
      assert.equal(details.ok, false);
      assert.equal(details.errors[0].code, 'SSH_INVALID_TIMEOUT');
    } finally {
      process.env.PATH = originalPath;
    }
  } finally {
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    await rm(dir, { recursive: true, force: true });
  }
});

test('omitting host uses the active remote host before falling back to defaultHost', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-active-fallback-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  const originalPath = process.env.PATH;
  t.after(() => {
    deactivateRemote();
    process.env.PATH = originalPath;
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
  });

  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({
      defaultHost: 'robot-01',
      hosts: {
        'robot-01': { hostname: '127.0.0.1', remoteWorkspace: '/w1' },
        'robot-02': { hostname: '127.0.0.2', remoteWorkspace: '/w2', allowMutating: false },
      },
    }),
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;
  process.env.PATH = dir;

  activateRemote(
    buildProfile(
      'robot-02',
      { hostname: '127.0.0.2', remoteWorkspace: '/w2', allowMutating: false },
      [],
    ),
    dir,
  );
  const { tools } = loadExtension();
  const exec = tools.find((tool) => tool.name === 'ssh_exec');
  assert.ok(exec);

  const output = await callTool(exec, { command: 'rm -rf build', allowMutating: true }, dir);
  const details = output.details as { errors: { code: string; message: string }[] };
  assert.equal(details.errors[0].code, 'SSH_MUTATION_NOT_ALLOWED');
  assert.match(details.errors[0].message, /robot-02/);
  await rm(dir, { recursive: true, force: true });
});

test('a relative remote cwd is reported as SSH_INVALID_CWD instead of rejecting the tool call', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-relative-cwd-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    await rm(dir, { recursive: true, force: true });
  });

  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({
      hosts: { robot: { hostname: '127.0.0.1', remoteWorkspace: '/home/robot/ws' } },
    }),
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;
  // Any ssh spawn would fail: the cwd check has to happen before the transport.
  process.env.PATH = dir;

  const { tools } = loadExtension();
  const exec = tools.find((tool) => tool.name === 'ssh_exec');
  assert.ok(exec);

  const output = await callTool(exec, { host: 'robot', command: 'pwd', cwd: 'ws' }, dir);
  const details = output.details as {
    ok: boolean;
    errors: { code: string; message: string }[];
  };
  assert.equal(details.ok, false);
  assert.equal(details.errors[0].code, 'SSH_INVALID_CWD');
  assert.match(details.errors[0].message, /absolute path/);
});

test('a running container whose probe fails is reported as a remote failure, not as not running', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-running-container-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  const originalControl = process.env.PI_SSH_HELPER_CONTROL_DIR;
  const originalSshConfig = process.env.PI_SSH_CONFIG;
  const originalPath = process.env.PATH;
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

  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({
      hosts: {
        robot: {
          hostname: '127.0.0.1',
          remoteWorkspace: '/home/robot/ws',
          container: 'cloi-robo-claw',
          containerWorkdir: '/ws',
        },
      },
    }),
  );
  await writeFile(
    join(dir, 'ssh'),
    [
      '#!/bin/sh',
      'case " $* " in',
      '  *" -N -f "*) exit 0;;',
      '  *" docker inspect "*) printf "running\\n"; exit 0;;',
      'esac',
      'printf "bash: docker: command not found\\n" >&2',
      'exit 1',
    ].join('\n'),
    { mode: 0o755 },
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;
  process.env.PI_SSH_HELPER_CONTROL_DIR = join(dir, 'ctl');
  process.env.PI_SSH_CONFIG = join(dir, 'no-ssh-config');
  process.env.PATH = `${dir}:${originalPath ?? ''}`;

  const { tools } = loadExtension();
  const status = tools.find((tool) => tool.name === 'ssh_host_status');
  assert.ok(status);

  const output = await callTool(status, { host: 'robot' }, dir);
  const details = output.details as {
    ok: boolean;
    errors: { code: string; message: string }[];
  };
  assert.equal(details.ok, false);
  assert.equal(details.errors[0].code, 'SSH_UNREACHABLE');
  assert.match(details.errors[0].message, /docker: command not found/);
});

test('cancelled ssh_exec reports SSH_CANCELLED instead of REMOTE_COMMAND_FAILED', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-cancel-'));
  const originalConfig = process.env.PI_SSH_HELPER_CONFIG;
  const originalControl = process.env.PI_SSH_HELPER_CONTROL_DIR;
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    if (originalConfig === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = originalConfig;
    if (originalControl === undefined) delete process.env.PI_SSH_HELPER_CONTROL_DIR;
    else process.env.PI_SSH_HELPER_CONTROL_DIR = originalControl;
    await rm(dir, { recursive: true, force: true });
  });

  const configPath = join(dir, 'ssh-helper.json');
  await writeFile(
    configPath,
    JSON.stringify({
      hosts: { robot: { hostname: '127.0.0.1', remoteWorkspace: '/w' } },
    }),
  );
  await writeFile(
    join(dir, 'ssh'),
    '#!/bin/sh\ncase " $* " in *" -N -f "*) exit 0;; esac\ntrap \'\' TERM\nsleep 30\n',
    { mode: 0o755 },
  );
  process.env.PI_SSH_HELPER_CONFIG = configPath;
  process.env.PI_SSH_HELPER_CONTROL_DIR = join(dir, 'ctl');
  process.env.PATH = `${dir}:${originalPath ?? ''}`;

  const { tools } = loadExtension();
  const exec = tools.find((tool) => tool.name === 'ssh_exec');
  assert.ok(exec);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 150);
  const output = await exec.execute(
    'test-cancel',
    { host: 'robot', command: 'echo hi' } as never,
    controller.signal,
    undefined,
    toolContext(dir),
  );
  const details = (
    output as unknown as { details: { ok: boolean; errors: { code: string; message: string }[] } }
  ).details;
  assert.equal(details.ok, false);
  assert.equal(details.errors[0].code, 'SSH_CANCELLED');
  assert.match(details.errors[0].message, /cancelled/);
});
