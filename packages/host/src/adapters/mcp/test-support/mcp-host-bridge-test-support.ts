import { request } from "node:http";
import type { RepoConfig } from "@openducktor/contracts";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { Effect } from "effect";
import type { OdtMcpBridgeService } from "../../../application/mcp/odt-mcp-bridge-service";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import { HostOperationError } from "../../../effect/host-errors";
import { createWorkspaceSettingsServiceTestDouble } from "../../../test-support/service-test-doubles";

export const repoConfig: RepoConfig = {
  workspaceId: "repo",
  workspaceName: "Repo",
  environment: {},
  checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: "/repo" } }],
  branchPrefix: "odt",
  defaultTargetBranch: { remote: "origin", branch: "main" },
  git: {},
  hooks: { beforeWorktreeRemoval: [] },
  actions: { items: [], defaultActionId: null },
  worktreeCopyPaths: [],
  promptOverrides: {},
  promptAppends: {},
  agentDefaults: {},
  agentStudioState: { openTaskIds: [] },
};
export const unexpectedBrowserTool: OdtMcpBridgeService["invokeBrowserTool"] = () =>
  Effect.die(new Error("unexpected browser tool invocation"));
export const unexpectedTaskTool: OdtMcpBridgeService["invoke"] = () =>
  Effect.die(new Error("unexpected scoped tool invocation"));
export const unexpectedSessionTool: OdtMcpBridgeService["invokeSessionTool"] = () =>
  Effect.die(new Error("unexpected session tool invocation"));
export const createWorkspaceSettingsService = (): WorkspaceSettingsService =>
  createWorkspaceSettingsServiceTestDouble({
    getLocalRepoConfig(workspace) {
      const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
      return Effect.tryPromise({
        try: async () => {
          if (workspaceId !== "repo") {
            throw new Error(`Workspace is not configured: ${workspaceId}`);
          }
          return repoConfig;
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
  });
export const requestJson = (
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{
  status: number;
  body: unknown;
}> =>
  new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers: Record<string, string> = {};
    if (body) {
      headers["Content-Type"] = "application/json";
    }
    if (options.headers) {
      Object.assign(headers, options.headers);
    }
    const req = request(
      url,
      {
        method: options.method ?? "GET",
        headers,
      },
      (response) => {
        let payload = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          payload += chunk;
        });
        response.on("end", () => {
          const parsedBody: unknown = payload ? JSON.parse(payload) : null;
          resolve({
            status: response.statusCode ?? 0,
            body: parsedBody,
          });
        });
      },
    );
    req.on("error", reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
