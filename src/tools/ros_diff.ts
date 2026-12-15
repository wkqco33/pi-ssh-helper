import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { loadHostCatalog, profileFor } from '../hosts.ts';
import { defaultControlDirPath } from '../ssh/config.ts';
import type { RemoteProfile } from '../ssh/profile.ts';
import { collectRosDiff } from '../ssh/ros_diff.ts';
import { containerUnavailable, diagnoseContainerFailure } from '../ssh/transport.ts';
import { HOST_PARAM, failed, result, sshFailureMessage, text } from './common.ts';

const MAX_TIMEOUT_SECONDS = 60;

export function registerRosDiffTool(pi: ExtensionAPI): void {
  pi.registerTool({
    name: 'ssh_ros_diff',
    label: 'SSH ROS/DDS Diff',
    description:
      'Compare local and remote ROS/DDS environment variables (ROS_DOMAIN_ID, RMW_IMPLEMENTATION, CYCLONEDDS_URI, ROS_LOCALHOST_ONLY, ROS_DISTRO) and optionally ros2 topic/node graphs. Read-only.',
    promptSnippet: 'Compare local and remote ROS/DDS environment and graph',
    parameters: Type.Object({
      host: HOST_PARAM,
      includeGraph: Type.Optional(
        Type.Boolean({
          description:
            'Also compare `ros2 topic list --no-daemon` and `ros2 node list --no-daemon`. Defaults to true.',
        }),
      ),
      timeoutSeconds: Type.Optional(
        Type.Number({
          description: `Wall-clock timeout in seconds. Defaults to 15; values above ${MAX_TIMEOUT_SECONDS} are rejected.`,
        }),
      ),
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
    async execute(_id, params, signal, _update, ctx) {
      const started = Date.now();
      let profile: RemoteProfile;
      try {
        profile = profileFor(await loadHostCatalog(), params.host);
      } catch (error) {
        return failed(ctx.cwd, started, (error as Error).message, 'SSH_CONFIG_INVALID');
      }

      const timeoutSeconds = params.timeoutSeconds ?? 15;
      if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
        return failed(
          ctx.cwd,
          started,
          `timeoutSeconds must be positive (got ${timeoutSeconds})`,
          'SSH_INVALID_TIMEOUT',
        );
      }
      if (timeoutSeconds > MAX_TIMEOUT_SECONDS) {
        return failed(
          ctx.cwd,
          started,
          `timeoutSeconds must be at most ${MAX_TIMEOUT_SECONDS} (got ${timeoutSeconds})`,
          'SSH_INVALID_TIMEOUT',
        );
      }

      const includeGraph = params.includeGraph ?? true;
      const controlDir = defaultControlDirPath();
      const outcome = await collectRosDiff(profile, ctx.cwd, {
        includeGraph,
        timeoutMs: timeoutSeconds * 1000,
        controlDir,
        signal,
      });

      if (outcome.remoteExitCode !== 0) {
        if (
          !outcome.remoteTimedOut &&
          !outcome.remoteCancelled &&
          profile.container !== undefined
        ) {
          const diag = await diagnoseContainerFailure(profile, controlDir, signal);
          if (containerUnavailable(diag)) {
            return failed(
              ctx.cwd,
              started,
              `container "${profile.container}" on ${profile.alias} is ${diag.containerStatus ?? 'not running'}`,
              'SSH_CONTAINER_NOT_RUNNING',
            );
          }
        }
        return failed(
          ctx.cwd,
          started,
          `cannot inspect ROS on ${profile.alias}: ${sshFailureMessage(outcome.remoteStderr, outcome.remoteExitCode, outcome.remoteTimedOut, outcome.remoteCancelled)}`,
          outcome.remoteCancelled ? 'SSH_CANCELLED' : 'SSH_UNREACHABLE',
        );
      }

      const { report } = outcome;
      return text(
        result(ctx.cwd, started, {
          ok: true,
          summary:
            report.findings.length === 0
              ? `${profile.alias}: local and remote ROS/DDS environments match`
              : `${profile.alias}: ${report.findings.length} ROS/DDS difference(s) found`,
          data: {
            alias: profile.alias,
            container: profile.container ?? null,
            ...report,
          },
          evidence: [{ kind: 'ssh-ros-diff', message: `${profile.alias} (${profile.hostname})` }],
          warnings: report.findings.map((message) => ({
            code: 'ROS_DDS_DIFF',
            message,
            severity: 'warning' as const,
          })),
          errors: [],
          suggestions: report.suggestions.map((message) => ({
            message,
            confidence: 'high' as const,
          })),
        }),
      );
    },
  });
}
