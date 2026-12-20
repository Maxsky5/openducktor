import {
  type AppPlatform,
  type RunnerId,
  type SystemOpenDirectoryInToolRequest,
  type SystemOpenFileRequest,
  systemOpenFileRequestSchema,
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
  runnerId: RunnerId,
  forceRefresh = false,
): Promise<SystemOpenInToolInfo[]> => {
  const request = systemListOpenInToolsRequestSchema.parse({ runnerId, forceRefresh });
  return invokeFn("system_list_open_in_tools", request);
};

const systemOpenDirectoryInTool = async (
  invokeFn: HostCommandInvoke,
  runnerId: RunnerId,
  directoryPath: string,
  toolId: SystemOpenInToolId,
): Promise<void> => {
  const request: SystemOpenDirectoryInToolRequest = systemOpenDirectoryInToolRequestSchema.parse({
    runnerId,
    directoryPath,
    toolId,
  });
  await invokeFn("system_open_directory_in_tool", request);
};

const systemGetPlatform = async (
  invokeFn: HostCommandInvoke,
  runnerId: RunnerId,
): Promise<AppPlatform> => {
  return invokeFn("system_get_platform", { runnerId });
};

export class HostSystemClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async systemGetPlatform(runnerId: RunnerId): Promise<AppPlatform> {
    return systemGetPlatform(this.invokeFn, runnerId);
  }

  async systemListOpenInTools(
    runnerId: RunnerId,
    forceRefresh = false,
  ): Promise<SystemOpenInToolInfo[]> {
    return systemListOpenInTools(this.invokeFn, runnerId, forceRefresh);
  }

  async systemOpenDirectoryInTool(
    runnerId: RunnerId,
    directoryPath: string,
    toolId: SystemOpenInToolId,
  ): Promise<void> {
    return systemOpenDirectoryInTool(this.invokeFn, runnerId, directoryPath, toolId);
  }

  /** Opens, reveals, or opens with the default app one file of the runner machine. Local shell only. */
  async systemOpenFile(request: SystemOpenFileRequest): Promise<void> {
    await this.invokeFn("system_open_file", systemOpenFileRequestSchema.parse(request));
  }

  /** Opens a URL in the system browser of the runner machine. Only a local shell may send it. */
  async openExternalUrl(runnerId: RunnerId, url: string): Promise<void> {
    await this.invokeFn("open_external_url", { runnerId, url });
  }

  /** Lists the processes of the open workspaces. Only a local shell may send it. */
  async workspaceProcessesList(
    runnerId: RunnerId,
    options?: InvokeOptions,
  ): Promise<WorkspaceProcessList> {
    return this.invokeFn("workspace_processes_list", { runnerId }, options);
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
