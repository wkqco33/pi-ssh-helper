import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { registerExecTool } from './exec.ts';
import { registerHostTools } from './host.ts';
import { registerRosDiffTool } from './ros_diff.ts';

export function registerAllTools(pi: ExtensionAPI): void {
  registerHostTools(pi);
  registerExecTool(pi);
  registerRosDiffTool(pi);
}
