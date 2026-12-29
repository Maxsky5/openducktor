import { expect, test } from "bun:test";
import type { HostCommandArgs, HostCommandName } from "@openducktor/contracts";
import { createHostClient } from "./index";

test("public client routes the Custom Agent Role list and validates returned records", async () => {
  const role = { id: "role-1", name: "Reviewer", systemPrompt: "Review code." };
  const calls: Array<{ command: HostCommandName; args: HostCommandArgs }> = [];
  const client = createHostClient(async (command, args, schema) => {
    calls.push({ command, args });
    return schema.parse([role]);
  });
  expect(await client.customAgentRoleList()).toEqual([role]);
  expect(calls).toEqual([{ command: "custom_agent_role_list", args: undefined }]);
  const invalid = createHostClient(async (_command, _args, schema) =>
    schema.parse([{ name: "Missing fields" }]),
  );
  await expect(invalid.customAgentRoleList()).rejects.toThrow();
});
