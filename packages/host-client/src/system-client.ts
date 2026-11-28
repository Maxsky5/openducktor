import {
  type AppPlatform,
  type SystemOpenDirectoryInToolRequest,
  type SystemOpenInToolId,
  type SystemOpenInToolInfo,
  systemListOpenInToolsRequestSchema,
  systemOpenDirectoryInToolRequestSchema,
  type WorkspaceProcessList,
  type WorkspaceProcessStopRequest,
  workspaceProcessStopRequestSchema,
  type WorkspaceProcessStopResponse,
} from "@openducktor/contracts";
import type { HostCommandInvoke, InvokeOptions } from "./invoke-utils";

const systemListOpenInTools = async (
  invokeFn: HostCommandInvoke,
  forceRefresh = false,
): Promise<SystemOpenInToolInfo[]> => {
  const request = systemListOpenInToolsRequestSchema.parse({ forceRefresh });
  return invokeFn("system_list_open_in_tools", request);
};

const systemOpenDirectoryInTool = async (
  invokeFn: HostCommandInvoke,
  directoryPath: string,
  toolId: SystemOpenInToolId,
): Promise<void> => {
  const request: SystemOpenDirectoryInToolRequest = systemOpenDirectoryInToolRequestSchema.parse({
    directoryPath,
    toolId,
  });
  await invokeFn("system_open_directory_in_tool", request);
};

const systemGetPlatform = async (invokeFn: HostCommandInvoke): Promise<AppPlatform> => {
  return invokeFn("system_get_platform", undefined);
};

export class HostSystemClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async systemGetPlatform(): Promise<AppPlatform> {
    return systemGetPlatform(this.invokeFn);
  }

  async systemListOpenInTools(forceRefresh = false): Promise<SystemOpenInToolInfo[]> {
    return systemListOpenInTools(this.invokeFn, forceRefresh);
  }

  async systemOpenDirectoryInTool(
    directoryPath: string,
    toolId: SystemOpenInToolId,
  ): Promise<void> {
    return systemOpenDirectoryInTool(this.invokeFn, directoryPath, toolId);
  }

  /** Opens a URL in the system browser of the host machine. Only a local shell may send it. */
  async openExternalUrl(url: string): Promise<void> {
    await this.invokeFn("open_external_url", { url });
  }

  /** Lists the processes of the open workspaces. Only a local shell may send it. */
  async workspaceProcessesList(options?: InvokeOptions): Promise<WorkspaceProcessList> {
    return this.invokeFn("workspace_processes_list", {}, options);
  }

  /** Stops processes after the host checks them again. Only a local shell may send it. */
  async workspaceProcessStop(
    request: WorkspaceProcessStopRequest,
  ): Promise<WorkspaceProcessStopResponse> {
    return this.invokeFn(
      "workspace_process_stop",
      workspaceProcessStopRequestSchema.parse(request),
    );
  }
}
