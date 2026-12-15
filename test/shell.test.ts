import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildProfile } from '../src/ssh/profile.ts';
import { buildRemoteShellCommand } from '../src/ssh/shell.ts';
import { remoteProbeCommand } from '../src/ssh/transport.ts';

const CONTAINER_PROFILE = buildProfile(
  'robot',
  {
    hostname: '10.0.0.5',
    remoteWorkspace: '/home/robot/ws',
    container: 'cloi-robo-claw',
    containerWorkdir: '/ws',
    prelude: ['false'],
    env: { ROS_DOMAIN_ID: '42' },
  },
  [],
);

test('host-side ssh_exec on a container profile skips container prelude and env', () => {
  const command = buildRemoteShellCommand(CONTAINER_PROFILE, {
    command: 'printf ok',
    cwd: '/tmp',
  });
  assert.doesNotMatch(command, /false/);
  assert.doesNotMatch(command, /ROS_DOMAIN_ID/);
  assert.equal(execFileSync('sh', ['-c', command], { encoding: 'utf8' }), 'ok');
});

test('container-side ssh_exec applies container prelude and env', () => {
  const profile = buildProfile(
    'robot',
    {
      hostname: '10.0.0.5',
      remoteWorkspace: '/home/robot/ws',
      container: 'cloi-robo-claw',
      containerWorkdir: '/ws',
      prelude: ['export PRELUDE_OK=yes'],
      env: { ROS_DOMAIN_ID: '42' },
    },
    [],
  );
  const command = buildRemoteShellCommand(profile, {
    command: 'printf "%s:%s" "$ROS_DOMAIN_ID" "$PRELUDE_OK"',
    container: { name: 'cloi-robo-claw', workdir: '/ws' },
  });
  assert.match(command, /^docker exec -w '\/ws' 'cloi-robo-claw' bash -lc /);
  assert.match(command, /export ROS_DOMAIN_ID=/);
  assert.match(command, /export PRELUDE_OK=yes/);
});

test('semicolons, ||, and trailing comments in command cannot bypass a failed cd or prelude', () => {
  const profile = buildProfile('broken', { remoteWorkspace: '/w', prelude: ['false'] }, []);
  const command = buildRemoteShellCommand(profile, {
    command: 'printf leaked; printf again || true # comment',
    cwd: '/tmp',
  });
  assert.throws(() => execFileSync('sh', ['-c', command], { encoding: 'utf8' }));
});

test('shell and probe commands apply the same env and prelude setup', () => {
  const profile = buildProfile(
    'robot',
    {
      remoteWorkspace: '/w',
      prelude: ['export PRELUDE_OK=ok'],
      env: { ROS_DOMAIN_ID: '42' },
    },
    [],
  );
  const body = 'printf "%s:%s" "$ROS_DOMAIN_ID" "$PRELUDE_OK"';
  const shellCommand = buildRemoteShellCommand(profile, { command: body, cwd: '/tmp' });
  const probeCommand = remoteProbeCommand(profile, body);

  assert.equal(execFileSync('sh', ['-c', shellCommand], { encoding: 'utf8' }), '42:ok');
  assert.equal(execFileSync('sh', ['-c', probeCommand], { encoding: 'utf8' }), '42:ok');
});

test('shell and probe builders reject an invalid env name like helper commands do', () => {
  const profile = buildProfile('robot', { remoteWorkspace: '/w' }, []);
  const broken = { ...profile, env: { 'BAD NAME': 'x' } };
  assert.throws(
    () => buildRemoteShellCommand(broken, { command: 'true', cwd: '/tmp' }),
    /not a shell variable name/,
  );
  assert.throws(() => remoteProbeCommand(broken, 'printf hi'), /not a shell variable name/);
});
