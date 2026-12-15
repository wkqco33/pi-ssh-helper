import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import extension from '../extensions/index.ts';
import { matchHostByCwd, type HostCatalog } from '../src/hosts.ts';
import { activeRemote, deactivateRemote } from '../src/session.ts';

type Handler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

interface Notification {
  message: string;
  level: string;
}

interface Fixture {
  dir: string;
  notifications: Notification[];
  statuses: Map<string, string | undefined>;
  ctx: ExtensionCommandContext;
  cleanup: () => Promise<void>;
}

const FAKE_SSH_OK = [
  '#!/bin/sh',
  'case " $* " in',
  '  *" -N -f "*) exit 0;;',
  '  *" -O exit "*) exit 0;;',
  'esac',
  'printf "os=Linux\\n"',
  'printf "bash=/bin/bash\\n"',
  'printf "ros2=/opt/ros/jazzy/bin/ros2\\n"',
  'printf "workdir_exists=yes\\n"',
].join('\n');

function loadRemoteCommand(): Handler {
  let handler: Handler | undefined;
  const pi = {
    registerTool: () => undefined,
    registerCommand: (name: string, command: { handler: Handler }) => {
      if (name === 'ssh-remote') handler = command.handler;
    },
    on: () => undefined,
  } as unknown as ExtensionAPI;
  extension(pi);
  assert.ok(handler);
  return handler;
}

async function setupFixture(config: (dir: string) => unknown, sshScript: string): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), 'pi-ssh-command-'));
  const configPath = join(dir, 'ssh-helper.json');
  const original = {
    config: process.env.PI_SSH_HELPER_CONFIG,
    control: process.env.PI_SSH_HELPER_CONTROL_DIR,
    sshConfig: process.env.PI_SSH_CONFIG,
    path: process.env.PATH,
  };
  await writeFile(configPath, JSON.stringify(config(dir)));
  await writeFile(join(dir, 'ssh'), sshScript, { mode: 0o755 });
  process.env.PI_SSH_HELPER_CONFIG = configPath;
  process.env.PI_SSH_HELPER_CONTROL_DIR = join(dir, 'ctl');
  process.env.PI_SSH_CONFIG = join(dir, 'no-ssh-config');
  process.env.PATH = `${dir}:${original.path ?? ''}`;

  const notifications: Notification[] = [];
  const statuses = new Map<string, string | undefined>();
  const ctx = {
    cwd: dir,
    ui: {
      notify: (message: string, level: string) => notifications.push({ message, level }),
      setStatus: (key: string, value: string | undefined) => statuses.set(key, value),
    },
  } as unknown as ExtensionCommandContext;

  const cleanup = async (): Promise<void> => {
    deactivateRemote();
    process.env.PATH = original.path;
    if (original.config === undefined) delete process.env.PI_SSH_HELPER_CONFIG;
    else process.env.PI_SSH_HELPER_CONFIG = original.config;
    if (original.control === undefined) delete process.env.PI_SSH_HELPER_CONTROL_DIR;
    else process.env.PI_SSH_HELPER_CONTROL_DIR = original.control;
    if (original.sshConfig === undefined) delete process.env.PI_SSH_CONFIG;
    else process.env.PI_SSH_CONFIG = original.sshConfig;
    await rm(dir, { recursive: true, force: true });
  };

  return { dir, notifications, statuses, ctx, cleanup };
}

test('matchHostByCwd picks the longest matching localWorkspace prefix', () => {
  const catalog: HostCatalog = {
    config: {
      hosts: {
        ws: { localWorkspace: '/home/me/ws' },
        nested: { localWorkspace: '/home/me/ws/pkg' },
        root: { localWorkspace: '/' },
      },
    },
    sshHosts: [],
    aliases: ['nested', 'root', 'ws'],
  };
  assert.equal(matchHostByCwd(catalog, '/home/me/ws/pkg/src'), 'nested');
  assert.equal(matchHostByCwd(catalog, '/home/me/ws/other'), 'ws');
  assert.equal(matchHostByCwd(catalog, '/home/me/ws'), 'ws');
  assert.equal(matchHostByCwd(catalog, '/var/tmp'), 'root');

  const withoutRoot: HostCatalog = {
    config: { hosts: { ws: { localWorkspace: '/home/me/ws' } } },
    sshHosts: [],
    aliases: ['ws'],
  };
  assert.equal(matchHostByCwd(withoutRoot, '/var/tmp'), undefined);
});

test('/ssh-remote on activates the host matching cwd and off restores local execution', async (t) => {
  const fixture = await setupFixture(
    (dir) => ({
      hosts: {
        robot: { hostname: '127.0.0.1', remoteWorkspace: '/home/robot/ws', localWorkspace: dir },
      },
    }),
    FAKE_SSH_OK,
  );
  t.after(fixture.cleanup);
  const handler = loadRemoteCommand();

  await handler('on', fixture.ctx);
  assert.equal(activeRemote()?.profile.alias, 'robot');
  assert.equal(activeRemote()?.localRoot, fixture.dir);
  assert.equal(fixture.statuses.get('ssh-remote'), 'SSH: robot (helpers=remote)');
  assert.ok(fixture.notifications.some((entry) => /active/.test(entry.message)));

  await handler('off', fixture.ctx);
  assert.equal(activeRemote(), null);
  assert.equal(fixture.statuses.get('ssh-remote'), undefined);
  assert.match(fixture.notifications.at(-1)?.message ?? '', /deactivated/);
});

test('/ssh-remote off reports when no host is active', async (t) => {
  const fixture = await setupFixture(() => ({ hosts: {} }), FAKE_SSH_OK);
  t.after(fixture.cleanup);
  const handler = loadRemoteCommand();

  await handler('off', fixture.ctx);
  assert.match(fixture.notifications.at(-1)?.message ?? '', /already inactive/);
});

test('/ssh-remote reconnect warns when inactive and re-probes the active host', async (t) => {
  const fixture = await setupFixture(
    () => ({ hosts: { robot: { hostname: '127.0.0.1', remoteWorkspace: '/home/robot/ws' } } }),
    FAKE_SSH_OK,
  );
  t.after(fixture.cleanup);
  const handler = loadRemoteCommand();

  await handler('reconnect', fixture.ctx);
  assert.equal(fixture.notifications.at(-1)?.level, 'warning');
  assert.match(fixture.notifications.at(-1)?.message ?? '', /inactive/);

  fixture.notifications.length = 0;
  await handler('on robot', fixture.ctx);
  fixture.notifications.length = 0;
  await handler('reconnect', fixture.ctx);
  assert.equal(activeRemote()?.profile.alias, 'robot');
  assert.ok(
    fixture.notifications.some(
      (entry) => entry.level === 'info' && /reconnected/.test(entry.message),
    ),
  );
});

test('/ssh-remote hosts lists aliases with default, cwd, container, and read-only tags', async (t) => {
  const fixture = await setupFixture(
    (dir) => ({
      defaultHost: 'robot-01',
      hosts: {
        'robot-01': {
          hostname: '127.0.0.1',
          remoteWorkspace: '/home/robot/ws',
          localWorkspace: dir,
        },
        'robot-02': {
          hostname: '127.0.0.2',
          remoteWorkspace: '/home/robot/ws2',
          container: 'box',
          containerWorkdir: '/ws',
          allowMutating: false,
        },
      },
    }),
    FAKE_SSH_OK,
  );
  t.after(fixture.cleanup);
  const handler = loadRemoteCommand();

  await handler('hosts', fixture.ctx);
  const message = fixture.notifications.at(-1)?.message ?? '';
  assert.match(message, /SSH hosts:/);
  assert.match(message, /robot-01 → \/home\/robot\/ws \[default, cwd\]/);
  assert.match(message, /robot-02 → \/ws \[container:box, ro\]/);
});

test('/ssh-remote on reports a running container probe failure as unreachable', async (t) => {
  const fakeSsh = [
    '#!/bin/sh',
    'case " $* " in',
    '  *" -N -f "*) exit 0;;',
    '  *" docker inspect "*) printf "running\\n"; exit 0;;',
    'esac',
    'printf "bash: docker: command not found\\n" >&2',
    'exit 1',
  ].join('\n');
  const fixture = await setupFixture(
    () => ({
      hosts: {
        robot: {
          hostname: '127.0.0.1',
          remoteWorkspace: '/home/robot/ws',
          container: 'cloi-robo-claw',
          containerWorkdir: '/ws',
        },
      },
    }),
    fakeSsh,
  );
  t.after(fixture.cleanup);
  const handler = loadRemoteCommand();

  await handler('on robot', fixture.ctx);
  assert.equal(activeRemote(), null);
  const last = fixture.notifications.at(-1);
  assert.equal(last?.level, 'error');
  assert.match(last?.message ?? '', /not reachable/);
  assert.doesNotMatch(last?.message ?? '', /container .* is running/);
});
