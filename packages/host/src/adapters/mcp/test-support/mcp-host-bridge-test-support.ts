import { request } from "node:http";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { Effect } from "effect";
import type { WorkspaceSettingsService } from "../../../application/workspaces/workspace-settings-service";
import { HostOperationError } from "../../../effect/host-errors";
import { createWorkspaceSettingsServiceTestDouble } from "../../../test-support/service-test-doubles";
import type { McpHostBridgeService } from "../mcp-host-bridge-request-handler";

export const repoConfig = repoConfigFixture();
export const unexpectedBrowserTool: McpHostBridgeService["invokeBrowserTool"] = () =>
  Effect.die(new Error("unexpected browser tool invocation"));
export const unexpectedTaskTool: McpHostBridgeService["invoke"] = () =>
  Effect.die(new Error("unexpected scoped tool invocation"));
export const unexpectedSessionTool: McpHostBridgeService["invokeSessionTool"] = () =>
  Effect.die(new Error("unexpected session tool invocation"));
export const createWorkspaceSettingsService = (): WorkspaceSettingsService =>
  createWorkspaceSettingsServiceTestDouble({
    getLocalRepoConfig(workspace) {
      const workspaceId = workspace instanceof Object ? workspace.workspaceId : workspace;
      return workspaceId === "repo"
        ? Effect.succeed(repoConfig)
        : Effect.fail(
            new HostOperationError({
              operation: "test.effect",
              message: `Workspace is not configured: ${workspaceId}`,
            }),
          );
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
