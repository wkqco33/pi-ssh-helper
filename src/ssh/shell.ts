import type { RunResult } from 'pi-helper-core';
import { shQuote } from './quote.ts';
import { wrapContainer, type ContainerContext } from './command.ts';
import { runSshCommand } from './transport.ts';
import type { RemoteProfile } from './profile.ts';

/**
 * Runs a shell command the way a user would type it on the remote host.
 *
 * The command itself is *not* quoted: it is a shell expression by definition,
 * the same trust level as pi's own bash tool, and the caller gates it by risk
 * class before this runs. Only the working directory and prelude are quoted.
 */
export interface RemoteShellInput {
  command: string;
  /** Remote absolute directory; omitted means the login shell's default. */
  cwd?: string;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  controlDir?: string;
  /** When set, the command runs inside this container instead of on the host. */
  container?: ContainerContext;
}

export function buildRemoteShellCommand(profile: RemoteProfile, input: RemoteShellInput): string {
  if (input.cwd !== undefined && input.cwd !== '' && !input.cwd.startsWith('/')) {
    throw new Error(`remote cwd must be an absolute path: ${input.cwd}`);
  }

  // When a profile targets a container, its `prelude` and `env` belong inside
  // that container (e.g. `source /opt/ros/jazzy/setup.bash`). Running them on
  // the host during a host-side `ssh_exec` (like `docker ps`) would fail.
  const applyProfileSetup = input.container !== undefined || profile.container === undefined;
  const envExports = applyProfileSetup
    ? Object.entries(profile.env).map(([name, value]) => `export ${name}=${shQuote(value)}`)
    : [];
  const prelude = applyProfileSetup
    ? profile.prelude.map((line) => line.trim()).filter((line) => line !== '')
    : [];
  const setup = [...envExports, ...prelude];

  if (input.container !== undefined) {
    const body =
      setup.length === 0 ? input.command : [...setup, `{\n${input.command}\n}`].join(' && ');
    return wrapContainer(body, input.cwd ?? input.container.workdir, input.container);
  }

  const steps = input.cwd === undefined || input.cwd === '' ? [] : [`cd ${shQuote(input.cwd)}`];
  steps.push(...setup);
  const body =
    steps.length === 0 ? input.command : [...steps, `{\n${input.command}\n}`].join(' && ');
  return `bash -lc ${shQuote(body)}`;
}

export async function runRemoteShell(
  profile: RemoteProfile,
  controlDir: string,
  input: RemoteShellInput,
): Promise<RunResult> {
  const remoteCommand = buildRemoteShellCommand(profile, input);

  return runSshCommand(profile, controlDir, remoteCommand, {
    timeoutMs: input.timeoutMs ?? 120_000,
    maxBytes: input.maxBytes ?? 100 * 1024,
    signal: input.signal,
  });
}
