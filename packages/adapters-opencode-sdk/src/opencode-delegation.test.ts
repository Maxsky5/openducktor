import { expect, test } from "bun:test";
import type { RuntimeSessionScope } from "@openducktor/contracts";
import {
  wildcardMatches,
  forkNativePermissions,
  installOpenCodePolicy,
} from "./opencode-permissions";
import {
  location,
  nativeClient,
  noContent,
  ref,
  session,
  testWorkflowRolePolicy,
} from "./opencode-v2.test-support";

test.each([true, false])(
  "an OpenCode child keeps its own rules and the role limits on reattach (read-only %s)",
  async (readOnly) => {
    const directory = "/repo/worktree";
    const native = [
      { action: "read", resource: "*", effect: "allow" },
      { action: "read", resource: "local/**", effect: "deny" },
    ] as const;
    const detail = session({
      location: { directory },
      permissions: [...native],
    });
    const client = nativeClient(({ method, url, body }) => {
      if (url.pathname === "/api/location") return Response.json({ ...location, directory });
      if (url.pathname === "/api/mcp")
        return Response.json({
          location: { directory },
          data: [{ name: "other", status: { status: "connected" } }],
        });
      if (method === "PATCH") {
        Object.assign(detail, body);
        return noContent();
      }
      throw new Error(method + " " + url.pathname);
    });
    const scope: RuntimeSessionScope = {
      kind: "repository",
      workspaceId: ref.workspaceId,
      subagent: {
        subagentId: "worker",
        binding: {
          rolePolicy: { readOnly, tools: ["odt_get_subagent"] },
          mcpTools: ["odt_get_subagent"],
          native: [
            {
              kind: "opencode",
              policy: [
                { permission: "*", pattern: "*", action: "ask" },
                { permission: "read", pattern: "private/**", action: "deny" },
                { permission: "other_tool", pattern: "*", action: "ask" },
              ],
            },
          ],
        },
      },
    };
    const install = (create = false) =>
      installOpenCodePolicy({
        client,
        detail,
        scope,
        policySessionId: detail.id,
        ...(create && {
          creationSettings: {
            defaults: [
              { permission: "read", pattern: "ask/**", action: "ask" as const },
              { permission: "external_directory", pattern: "/sibling/**", action: "ask" as const },
            ],
            role: [],
          },
        }),
        resolveWorkflowRolePolicy: testWorkflowRolePolicy,
      });
    await install(true);
    const first = detail.permissions;
    await install();
    expect(detail.permissions).toEqual(first);
    const effect = (action: string, path = "*") =>
      detail.permissions?.findLast(
        (rule) => wildcardMatches(rule.action, action) && wildcardMatches(rule.resource, path),
      )?.effect;
    expect(effect("read", "src/index")).toBe("allow");
    expect(effect("read", "ask/key")).toBe("ask");
    expect(effect("read", "local/key")).toBe("deny");
    expect(effect("external_directory", "/sibling/file")).toBe("ask");
    expect(effect("external_directory", "/other/file")).toBeUndefined();
    expect(effect("external_directory", "*")).toBe("deny");
    expect(forkNativePermissions(detail, { ...ref, workingDirectory: directory })).toEqual(native);
    expect(effect("read", "../private/key")).toBe("allow");
    expect(effect("openducktor_odt_get_subagent")).toBe("allow");
    for (const action of ["shell", "edit"])
      expect(effect(action)).toBe(readOnly ? "deny" : undefined);
    expect(effect("other_tool", "any resource")).toBe("deny");
    for (const action of [
      "late_tool",
      "openducktor_odt_create_task",
      "subagent",
      "openducktor_workflows_odt_publish_workflow",
    ])
      expect(effect(action)).toBe("deny");
  },
);
