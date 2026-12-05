import { resolve } from 'node:path';
import { activeRemote } from './session.ts';
import {
  defaultConfigPath,
  defaultSshConfigPath,
  knownAliases,
  loadHelperConfig,
  loadSshConfig,
  type HelperConfig,
} from './ssh/config.ts';
import { buildProfile, type RemoteProfile, type SshConfigHost } from './ssh/profile.ts';

export interface HostCatalog {
  config: HelperConfig;
  sshHosts: SshConfigHost[];
  aliases: string[];
}

/**
 * Loads both configuration sources once per call.
 *
 * Caching would be a correctness risk here: a user edits the config file in the
 * middle of a session, and a stale cache would keep pointing tools at the
 * previous host.
 */
export async function loadHostCatalog(env: NodeJS.ProcessEnv = process.env): Promise<HostCatalog> {
  const config = await loadHelperConfig(defaultConfigPath(env));
  const sshHosts = await loadSshConfig(defaultSshConfigPath(env));
  return { config, sshHosts, aliases: knownAliases(config, sshHosts) };
}

/**
 * Resolves an alias to a validated profile.
 *
 * Omitting the alias falls back to the currently active remote host, then
 * `defaultHost`. Refusing to guess when neither is set keeps a tool from
 * silently probing an unrelated machine.
 */
export function profileFor(catalog: HostCatalog, alias?: string): RemoteProfile {
  const resolved = alias ?? activeRemote()?.profile.alias ?? catalog.config.defaultHost;
  if (resolved === undefined) {
    const known = catalog.aliases.length > 0 ? catalog.aliases.join(', ') : 'none configured';
    throw new Error(
      `no host given and no defaultHost is set (known hosts: ${known}). Configure ~/.pi/agent/ssh-helper.json or pass a host alias.`,
    );
  }
  return buildProfile(resolved, catalog.config.hosts[resolved], catalog.sshHosts);
}

function normalizeDir(dir: string): string {
  const resolved = resolve(dir);
  return resolved === '/' ? '/' : resolved.replace(/\/+$/, '');
}

/**
 * Finds the configured host whose `localWorkspace` best matches `cwd`
 * (longest exact or ancestor prefix).
 */
export function matchHostByCwd(catalog: HostCatalog, cwd: string): string | undefined {
  const normalizedCwd = normalizeDir(cwd);
  let bestAlias: string | undefined;
  let bestLength = -1;
  for (const [alias, overrides] of Object.entries(catalog.config.hosts)) {
    if (overrides.localWorkspace === undefined) continue;
    const root = normalizeDir(overrides.localWorkspace);
    const matches = root === '/' || normalizedCwd === root || normalizedCwd.startsWith(`${root}/`);
    if (matches && root.length > bestLength) {
      bestAlias = alias;
      bestLength = root.length;
    }
  }
  return bestAlias;
}
