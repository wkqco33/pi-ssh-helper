import { shJoin, shQuote } from './quote.ts';

/** One command as it will be assembled for the remote login shell. */
export interface RemoteCommandInput {
  /** Remote absolute working directory; empty means "leave it to the login shell". */
  cwd: string;
  /** Shell lines sourced before the command, e.g. a ROS setup file. */
  prelude?: readonly string[];
  /** Environment values to export, typically a helper's per-call overlay. */
  env?: Readonly<Record<string, string>>;
  executable: string;
  args: readonly string[];
}

/** Setup shared by every remote script: working directory, env, and prelude. */
export interface RemoteSetup {
  /** Remote absolute working directory; empty or undefined means "leave it to the login shell". */
  cwd?: string;
  /** Shell lines sourced before the body, e.g. a ROS setup file. */
  prelude?: readonly string[];
  /** Environment values to export, typically a helper's per-call overlay. */
  env?: Readonly<Record<string, string>>;
}

/** A raw shell body to run after the shared setup. */
export interface RemoteBodyInput extends RemoteSetup {
  body: string;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Setup steps every remote script shares, validated in one place. */
function setupSteps(setup: RemoteSetup): string[] {
  const steps: string[] = [];
  if (setup.cwd !== undefined && setup.cwd !== '') {
    if (!setup.cwd.startsWith('/')) {
      throw new Error(`remote cwd must be an absolute path: ${setup.cwd}`);
    }
    steps.push(`cd ${shQuote(setup.cwd)}`);
  }

  for (const [name, value] of Object.entries(setup.env ?? {})) {
    if (!ENV_NAME.test(name)) {
      throw new Error(`refusing to export ${JSON.stringify(name)}: not a shell variable name`);
    }
    steps.push(`export ${name}=${shQuote(value)}`);
  }

  // Prelude lines are configuration, not user input: they are the only place a
  // raw shell fragment is allowed, and a blank one is dropped rather than
  // turning the chain into a syntax error.
  for (const line of setup.prelude ?? []) {
    const trimmed = line.trim();
    if (trimmed !== '') steps.push(trimmed);
  }
  return steps;
}

/**
 * Script for one remote shell body: setup steps and the body grouped so `;`/`||`
 * inside it cannot bypass a failed `cd`, export, or prelude.
 *
 * The brace group stays multi-line so a trailing `# comment` in the body cannot
 * swallow the closing brace. With no setup the body is returned as-is, which
 * lets a bare probe run on a host that has no `bash`.
 */
export function buildRemoteBody(input: RemoteBodyInput): string {
  const steps = setupSteps(input);
  if (steps.length === 0) return input.body;
  return [...steps, `{\n${input.body}\n}`].join(' && ');
}

/**
 * The script the remote host runs, without the shell that launches it.
 *
 * Every caller-supplied value is quoted, so a path with a space or a `$(...)`
 * reaches the command as data. The `exec` matters: without it the shell stays
 * around as a parent, and killing the ssh client would leave the real command
 * running on the remote side.
 */
export function buildRemoteScript(input: RemoteCommandInput): string {
  return buildRemoteBody({
    cwd: input.cwd,
    prelude: input.prelude,
    env: input.env,
    body: `exec ${shJoin([input.executable, ...input.args])}`,
  });
}

/**
 * Wraps a script for the remote login shell, adding one quoting layer.
 *
 * `ssh host 'bash -lc ...'` is interpreted by the remote user's login shell
 * first, so the script needs its own layer of quoting on top of the quoting
 * inside it.
 */
export function wrapLoginShell(script: string): string {
  return `bash -lc ${shQuote(script)}`;
}

/** The full remote command, quoted for one more shell. */
export function buildRemoteCommand(input: RemoteCommandInput): string {
  return wrapLoginShell(buildRemoteScript(input));
}

/** A container to run inside, on hosts that keep their toolchain there. */
export interface ContainerContext {
  name: string;
  workdir: string;
}

/**
 * Wraps a script so it runs inside `container`, not on the host.
 *
 * `docker exec` passes its arguments without a shell, so the script only needs
 * one layer of quoting: the host shell that ssh starts. `-w` is used instead of
 * an inner `cd` so the working directory is validated by Docker itself and a
 * missing mount fails loudly rather than silently landing somewhere else.
 */
export function wrapContainer(
  script: string,
  cwd: string | undefined,
  container: ContainerContext,
  keepStdin = false,
): string {
  const args = ['docker', 'exec'];
  if (keepStdin) args.push('-i');
  if (cwd !== undefined && cwd !== '') {
    if (!cwd.startsWith('/')) throw new Error(`container cwd must be an absolute path: ${cwd}`);
    args.push('-w', shQuote(cwd));
  }
  args.push(shQuote(container.name), 'bash', '-lc', shQuote(script));
  return args.join(' ');
}
