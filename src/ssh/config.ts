import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { HostOverrides, SshConfigHost } from './profile.ts';
import { assertAlias, parseSshConfig } from './profile.ts';

/**
 * Two configuration sources, on purpose:
 *
 * - `~/.ssh/config` already holds the connection facts a user maintains (alias,
 *   jump host, identity file). Re-asking for them would immediately drift.
 * - This helper's own file holds what ssh has no concept of: where the project
 *   lives on the other side, which shell prelude to source, and whether remote
 *   mutation is allowed.
 *
 * The helper file wins per field, so an alias can reuse an ssh_config entry and
 * override only `remoteWorkspace`.
 */

export const CONFIG_PATH_ENV = 'PI_SSH_HELPER_CONFIG';
export const CONTROL_DIR_ENV = 'PI_SSH_HELPER_CONTROL_DIR';

export interface HelperConfig {
  /** Hosts by alias. */
  hosts: Record<string, HostOverrides>;
  /** Host used when a command omits one. */
  defaultHost?: string;
}

const OVERRIDE_KEYS = new Set([
  'hostname',
  'user',
  'port',
  'identityFile',
  'proxyJump',
  'remoteWorkspace',
  'localWorkspace',
  'prelude',
  'env',
  'allowMutating',
  'connectTimeoutSeconds',
  'container',
  'containerWorkdir',
]);

const TOP_LEVEL_KEYS = new Set(['hosts', 'defaultHost']);

export function defaultConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CONFIG_PATH_ENV];
  if (override !== undefined && override !== '') return override;
  return join(homedir(), '.pi', 'agent', 'ssh-helper.json');
}

export function defaultSshConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PI_SSH_CONFIG;
  if (override !== undefined && override !== '') return override;
  return join(homedir(), '.ssh', 'config');
}

export function defaultControlDirPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[CONTROL_DIR_ENV];
  if (override !== undefined && override !== '') return override;
  return join(homedir(), '.pi', 'agent', 'ssh-helper-control');
}

/**
 * Rejects unknown keys instead of ignoring them.
 *
 * A typo (`remoteWorksapce`) that is silently dropped would surface much later
 * as "the tool ran in the wrong directory", which is exactly the failure this
 * helper exists to prevent.
 */
export function parseHelperConfig(text: string, source: string): HelperConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source}: invalid JSON (${(error as Error).message})`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${source}: expected a JSON object`);
  }

  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new Error(`${source}: unknown key ${JSON.stringify(key)}`);
    }
  }

  const hostsRaw = record.hosts ?? {};
  if (typeof hostsRaw !== 'object' || hostsRaw === null || Array.isArray(hostsRaw)) {
    throw new Error(`${source}: "hosts" must be an object keyed by alias`);
  }

  const hosts: Record<string, HostOverrides> = {};
  for (const [alias, value] of Object.entries(hostsRaw as Record<string, unknown>)) {
    assertAlias(alias, `${source}: host alias`);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`${source}: host ${alias} must be an object`);
    }
    const entry = value as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (!OVERRIDE_KEYS.has(key)) {
        throw new Error(`${source}: host ${alias} has unknown key ${JSON.stringify(key)}`);
      }
    }
    hosts[alias] = validateOverrides(alias, entry, source);
  }

  const defaultHost = record.defaultHost;
  if (defaultHost !== undefined) {
    if (typeof defaultHost !== 'string')
      throw new Error(`${source}: "defaultHost" must be a string`);
    assertAlias(defaultHost, `${source}: defaultHost`);
    if (hosts[defaultHost] === undefined) {
      throw new Error(`${source}: defaultHost ${defaultHost} is not defined under "hosts"`);
    }
  }

  return defaultHost === undefined ? { hosts } : { hosts, defaultHost };
}

/**
 * Checks the value types the resolver relies on.
 *
 * `allowMutating: "yes"` would be truthy and silently enable remote mutation,
 * so a non-boolean is rejected here rather than trusted later.
 */
function validateOverrides(
  alias: string,
  entry: Record<string, unknown>,
  source: string,
): HostOverrides {
  const fail = (key: string, expected: string): never => {
    throw new Error(`${source}: host ${alias}.${key} must be ${expected}`);
  };
  const stringKeys = [
    'hostname',
    'user',
    'identityFile',
    'proxyJump',
    'remoteWorkspace',
    'localWorkspace',
    'container',
    'containerWorkdir',
  ] as const;
  for (const key of stringKeys) {
    const value = entry[key];
    if (value !== undefined && typeof value !== 'string') fail(key, 'a string');
  }
  for (const key of ['port', 'connectTimeoutSeconds'] as const) {
    const value = entry[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value))) {
      fail(key, 'an integer');
    }
  }
  const prelude = entry.prelude;
  if (
    prelude !== undefined &&
    (!Array.isArray(prelude) || prelude.some((line) => typeof line !== 'string'))
  ) {
    fail('prelude', 'a list of strings');
  }
  const allowMutating = entry.allowMutating;
  if (allowMutating !== undefined && typeof allowMutating !== 'boolean') {
    fail('allowMutating', 'a boolean');
  }
  const env = entry.env;
  if (env !== undefined) {
    if (typeof env !== 'object' || env === null || Array.isArray(env)) {
      fail('env', 'an object mapping variable names to strings');
    }
    for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        throw new Error(
          `${source}: host ${alias}.env key ${JSON.stringify(name)} is not a valid shell variable name`,
        );
      }
      if (typeof value !== 'string') {
        fail(`env.${name}`, 'a string');
      }
    }
  }
  return entry as HostOverrides;
}

/** Reads the helper config; a missing file is an empty config, not an error. */
export async function loadHelperConfig(path: string): Promise<HelperConfig> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { hosts: {} };
    throw new Error(`${path}: ${(error as Error).message}`);
  }
  return parseHelperConfig(text, path);
}

const MAX_INCLUDE_DEPTH = 8;

function expandTilde(filePath: string): string {
  if (filePath === '~') return homedir();
  if (filePath.startsWith('~/')) return join(homedir(), filePath.slice(2));
  return filePath;
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replace(/\\\*/g, '.*').replace(/\\\?/g, '.')}$`);
}

async function resolveIncludePattern(pattern: string, baseDir: string): Promise<string[]> {
  const unquoted =
    pattern.length >= 2 && pattern.startsWith('"') && pattern.endsWith('"')
      ? pattern.slice(1, -1)
      : pattern;
  const expanded = expandTilde(unquoted);
  const fullPath = expanded.startsWith('/') ? expanded : resolve(baseDir, expanded);
  if (!fullPath.includes('*') && !fullPath.includes('?')) {
    return [fullPath];
  }
  const dir = dirname(fullPath);
  const filePattern = basename(fullPath);
  try {
    const entries = await readdir(dir);
    const regex = wildcardToRegex(filePattern);
    return entries
      .filter((entry) => regex.test(entry))
      .sort()
      .map((entry) => join(dir, entry));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function loadSshConfigFile(
  filePath: string,
  visited: Set<string>,
  depth: number,
): Promise<SshConfigHost[]> {
  if (depth > MAX_INCLUDE_DEPTH) return [];
  const resolved = resolve(filePath);
  if (visited.has(resolved)) return [];
  visited.add(resolved);

  let text: string;
  try {
    text = await readFile(resolved, 'utf8');
  } catch (error) {
    // A missing top-level file or a missing include simply contributes no hosts.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`${filePath}: ${(error as Error).message}`);
  }

  const baseDir = dirname(resolved);
  const hosts: SshConfigHost[] = [];
  const chunk: string[] = [];

  const flushChunk = (): void => {
    if (chunk.length === 0) return;
    hosts.push(...parseSshConfig(chunk.join('\n')));
    chunk.length = 0;
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const hash = rawLine.indexOf('#');
    const stripped = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim();
    const includeMatch = /^include(?:\s*=\s*|\s+)(.+)$/i.exec(stripped);
    if (includeMatch) {
      flushChunk();
      const patterns = includeMatch[1].trim().split(/\s+/).filter(Boolean);
      for (const pattern of patterns) {
        const files = await resolveIncludePattern(pattern, baseDir);
        for (const file of files) {
          hosts.push(...(await loadSshConfigFile(file, visited, depth + 1)));
        }
      }
    } else {
      chunk.push(rawLine);
    }
  }
  flushChunk();
  return hosts;
}

/** Reads `~/.ssh/config` (resolving `Include` directives); a missing file simply means no aliases. */
export async function loadSshConfig(path: string): Promise<SshConfigHost[]> {
  return loadSshConfigFile(path, new Set(), 0);
}

/** Host aliases known to either source, sorted for a stable listing. */
export function knownAliases(config: HelperConfig, sshHosts: readonly SshConfigHost[]): string[] {
  const aliases = new Set(Object.keys(config.hosts));
  for (const host of sshHosts) {
    for (const pattern of host.patterns) {
      // A wildcard is not an alias a user can type; listing it would be noise.
      if (pattern.includes('*') || pattern.includes('?')) continue;
      aliases.add(pattern);
    }
  }
  return [...aliases].sort();
}
