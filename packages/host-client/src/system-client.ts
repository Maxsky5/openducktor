import {
  type AppPlatform,
  type RunnerId,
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

export class HostSystemClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  async systemGetPlatform(runnerId: RunnerId): Promise<AppPlatform> {
    return this.invokeFn("system_get_platform", { runnerId });
  }

  async systemListOpenInTools(
    runnerId: RunnerId,
    forceRefresh = false,
  ): Promise<SystemOpenInToolInfo[]> {
    const request = systemListOpenInToolsRequestSchema.parse({ runnerId, forceRefresh });
    return this.invokeFn("system_list_open_in_tools", request);
  }

  async systemOpenDirectoryInTool(
    runnerId: RunnerId,
    directoryPath: string,
    toolId: SystemOpenInToolId,
  ): Promise<void> {
    const request = systemOpenDirectoryInToolRequestSchema.parse({
      runnerId,
      directoryPath,
      toolId,
    });
    await this.invokeFn("system_open_directory_in_tool", request);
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
