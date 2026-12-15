import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { loadHostCatalog, matchHostByCwd, profileFor, type HostCatalog } from '../hosts.ts';
import { checkGitDrift } from '../ssh/git.ts';
import type { RemoteProfile } from '../ssh/profile.ts';
import {
  closeControlMaster,
  containerUnavailable,
  diagnoseContainerFailure,
  probeHost,
  remoteRootOf,
} from '../ssh/transport.ts';
import { activeRemote, activateRemote, deactivateRemote } from '../session.ts';

const STATUS_KEY = 'ssh-remote';
const USAGE =
  'usage: /ssh-remote on [host] [localWorkspace] | off | reconnect | status [--git] | hosts';

function statusText(profile: RemoteProfile): string {
  const container = profile.container ? ` [${profile.container}]` : '';
  const ro = profile.allowMutating ? '' : ' (ro)';
  return `SSH: ${profile.alias}${container}${ro} (helpers=remote)`;
}

export function registerRemoteCommand(pi: ExtensionAPI): void {
  pi.registerCommand('ssh-remote', {
    description:
      'Route pi helper tools (ros_*, py_*, rust_*) to a remote host over SSH, or report the current target',
    handler: async (args, ctx) => {
      const [subcommand = 'status', ...rest] = args.trim().split(/\s+/).filter(Boolean);
      switch (subcommand) {
        case 'on':
          await turnOn(rest, ctx);
          return;
        case 'off':
          await turnOff(ctx);
          return;
        case 'reconnect':
          await reconnect(ctx);
          return;
        case 'status':
          await showStatus(rest, ctx);
          return;
        case 'hosts':
          await listHosts(ctx);
          return;
        default:
          ctx.ui.notify(USAGE, 'warning');
      }
    },
  });

  // The transport is process-wide, so it must not outlive the session that
  // activated it: the next session in this process would silently be remote.
  pi.on('session_shutdown', () => {
    const previous = deactivateRemote();
    if (previous !== null) void closeControlMaster(previous).catch(() => false);
  });
}

async function turnOn(rest: string[], ctx: ExtensionCommandContext): Promise<void> {
  let catalog: HostCatalog;
  try {
    catalog = await loadHostCatalog();
  } catch (error) {
    ctx.ui.notify(`SSH: ${(error as Error).message}`, 'error');
    return;
  }

  const alias = rest[0] ?? matchHostByCwd(catalog, ctx.cwd) ?? catalog.config.defaultHost;
  if (alias === undefined) {
    ctx.ui.notify(USAGE, 'warning');
    return;
  }

  let profile: RemoteProfile;
  try {
    profile = profileFor(catalog, alias);
  } catch (error) {
    ctx.ui.notify(`SSH: ${(error as Error).message}`, 'error');
    return;
  }

  // Probe before installing the transport: activating first would redirect every
  // helper tool to a host that was never reachable.
  const probe = await probeHost(profile);
  if (probe.result.code !== 0) {
    if (!probe.result.timedOut && !probe.result.cancelled && profile.container !== undefined) {
      const diag = await diagnoseContainerFailure(profile);
      if (containerUnavailable(diag)) {
        ctx.ui.notify(
          `SSH: ${alias} is reachable, but container "${profile.container}" is ${diag.containerStatus ?? 'not running'}`,
          'error',
        );
        return;
      }
    }
    const detail = probe.result.timedOut
      ? 'timed out'
      : (probe.result.stderr.trim().split(/\r?\n/).at(-1) ??
        `exit code ${String(probe.result.code)}`);
    ctx.ui.notify(`SSH: ${alias} is not reachable — ${detail}`, 'error');
    return;
  }

  const localRoot = rest[1] ?? profile.localWorkspace ?? ctx.cwd;
  let active: ReturnType<typeof activateRemote>;
  try {
    active = activateRemote(profile, localRoot);
  } catch (error) {
    ctx.ui.notify(`SSH: ${(error as Error).message}`, 'error');
    return;
  }

  const targetRoot = remoteRootOf(profile);
  ctx.ui.setStatus(STATUS_KEY, statusText(profile));
  ctx.ui.notify(
    `SSH: ${profile.alias}${profile.container ? ` (container ${profile.container})` : ''} active — ${active.localRoot} → ${targetRoot}; helper tools now run remotely`,
    'info',
  );
  if (probe.workdirExists === false) {
    ctx.ui.notify(
      `SSH: warning — remote target directory ${targetRoot} does not exist on ${profile.alias}`,
      'warning',
    );
  }
  if (profile.prelude.length === 0) {
    ctx.ui.notify(
      `SSH: no prelude configured for ${profile.alias}; add a setup file to "prelude" if ros2 is not on the login PATH`,
      'warning',
    );
  }
}

async function turnOff(ctx: ExtensionCommandContext): Promise<void> {
  const previous = deactivateRemote();
  ctx.ui.setStatus(STATUS_KEY, undefined);
  if (previous !== null) {
    await closeControlMaster(previous).catch(() => false);
  }
  ctx.ui.notify(
    previous === null
      ? 'SSH: already inactive — helper tools run locally'
      : `SSH: ${previous.alias} deactivated — helper tools run locally again`,
    'info',
  );
}

async function reconnect(ctx: ExtensionCommandContext): Promise<void> {
  const active = activeRemote();
  if (active === null) {
    ctx.ui.notify('SSH: inactive — nothing to reconnect', 'warning');
    return;
  }
  await closeControlMaster(active.profile).catch(() => false);
  const probe = await probeHost(active.profile);
  if (probe.result.code !== 0) {
    if (
      !probe.result.timedOut &&
      !probe.result.cancelled &&
      active.profile.container !== undefined
    ) {
      const diag = await diagnoseContainerFailure(active.profile);
      if (containerUnavailable(diag)) {
        ctx.ui.notify(
          `SSH: ${active.profile.alias} is reachable, but container "${active.profile.container}" is ${diag.containerStatus ?? 'not running'}`,
          'error',
        );
        return;
      }
    }
    const detail = probe.result.timedOut
      ? 'timed out'
      : (probe.result.stderr.trim().split(/\r?\n/).at(-1) ??
        `exit code ${String(probe.result.code)}`);
    ctx.ui.notify(`SSH: ${active.profile.alias} reconnect failed — ${detail}`, 'error');
    return;
  }
  ctx.ui.setStatus(STATUS_KEY, statusText(active.profile));
  ctx.ui.notify(`SSH: ${active.profile.alias} reconnected (${probe.result.durationMs}ms)`, 'info');
}

async function showStatus(rest: string[], ctx: ExtensionCommandContext): Promise<void> {
  const active = activeRemote();
  if (active === null) {
    ctx.ui.notify('SSH: inactive — helper tools run locally', 'info');
    return;
  }
  const minutes = Math.max(0, Math.round((Date.now() - active.activatedAt) / 60_000));
  const targetRoot = remoteRootOf(active.profile);
  const container = active.profile.container ? ` [container ${active.profile.container}]` : '';
  let message = `SSH: ${active.profile.alias} (${active.profile.hostname})${container} active for ${minutes}m — ${active.localRoot} → ${targetRoot}, helpers=remote`;
  let level: 'info' | 'warning' = 'info';
  if (rest.includes('--git')) {
    const drift = await checkGitDrift(active.profile, active.localRoot);
    if (drift.inSync) {
      message += `\nGit: in sync (${drift.local?.branch ?? ''} @ ${drift.local?.head.slice(0, 8) ?? ''})`;
    } else {
      level = 'warning';
      message += `\nGit drift: ${drift.reasons.join('; ')}`;
    }
  }
  ctx.ui.notify(message, level);
}

async function listHosts(ctx: ExtensionCommandContext): Promise<void> {
  let catalog: HostCatalog;
  try {
    catalog = await loadHostCatalog();
  } catch (error) {
    ctx.ui.notify(`SSH: ${(error as Error).message}`, 'error');
    return;
  }
  const aliases = catalog.aliases;
  if (aliases.length === 0) {
    ctx.ui.notify(
      'SSH: no hosts found — add entries to ~/.pi/agent/ssh-helper.json or ~/.ssh/config',
      'warning',
    );
    return;
  }
  const activeAlias = activeRemote()?.profile.alias;
  const cwdAlias = matchHostByCwd(catalog, ctx.cwd);
  const lines = aliases.map((alias) => {
    const overrides = catalog.config.hosts[alias];
    const target =
      overrides?.containerWorkdir ?? overrides?.remoteWorkspace ?? '(no remoteWorkspace)';
    const tags: string[] = [];
    if (alias === catalog.config.defaultHost) tags.push('default');
    if (alias === cwdAlias) tags.push('cwd');
    if (overrides?.container) tags.push(`container:${overrides.container}`);
    if (overrides?.allowMutating === false) tags.push('ro');
    const prefix = alias === activeAlias ? '* ' : '  ';
    const suffix = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
    return `${prefix}${alias} → ${target}${suffix}`;
  });
  ctx.ui.notify(`SSH hosts:\n${lines.join('\n')}`, 'info');
}
