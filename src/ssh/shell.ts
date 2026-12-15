import type { RunResult } from 'pi-helper-core';
import {
  buildRemoteBody,
  wrapContainer,
  wrapLoginShell,
  type ContainerContext,
} from './command.ts';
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
  // When a profile targets a container, its `prelude` and `env` belong inside
  // that container (e.g. `source /opt/ros/jazzy/setup.bash`). Running them on
  // the host during a host-side `ssh_exec` (like `docker ps`) would fail.
  const applyProfileSetup = input.container !== undefined || profile.container === undefined;
  const env = applyProfileSetup ? profile.env : undefined;
  const prelude = applyProfileSetup ? profile.prelude : undefined;

  if (input.container !== undefined) {
    // `docker exec -w` sets the directory, so no inner `cd` is needed.
    const body = buildRemoteBody({ env, prelude, body: input.command });
    return wrapContainer(body, input.cwd ?? input.container.workdir, input.container);
  }

  const body = buildRemoteBody({ cwd: input.cwd, env, prelude, body: input.command });
  return wrapLoginShell(body);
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
