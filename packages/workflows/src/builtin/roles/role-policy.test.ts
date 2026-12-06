import { describe, expect, test } from "bun:test";
import { codexRuntimeConfigSchema } from "@openducktor/contracts";
import { resolveCodexRolePolicy } from "./role-policy";

describe("built-in role policy", () => {
  test("lets only write roles leave an inherited read-only Codex sandbox", () => {
    const config = codexRuntimeConfigSchema.parse({
      enabled: true,
      executablePath: "/bin/codex",
      defaults: {
        sandboxMode: "read-only",
        approvalPolicy: "untrusted",
        approvalsReviewer: "auto_review",
        commandNetworkAccess: true,
      },
    });

    expect(resolveCodexRolePolicy(config, "build")).toMatchObject({
      ok: true,
      policy: {
        sandboxMode: "workspace-write",
        adjustmentReason:
          "Build role requires workspace-write when sandboxMode is inherited from read-only.",
      },
    });
    for (const role of ["spec", "planner", "qa", null] as const) {
      const resolution = resolveCodexRolePolicy(config, role);
      expect(resolution).toMatchObject({ ok: true, policy: { sandboxMode: "read-only" } });
      expect(resolution.ok && resolution.policy.adjustmentReason).toBeUndefined();
    }
  });
});
