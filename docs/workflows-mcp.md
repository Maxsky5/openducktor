# Workflows MCP server

`openducktor_workflows` is the MCP server of the built-in `Workflow designer` role. It lets an agent do what the Workflows page and the workflow editor do. The `openducktor` server and external clients never list its tools. [External MCP](external-mcp.md) describes the `openducktor` server.

## Session binding

Only a Workspace Session with the role `builtin:workflow-designer` gets the server, next to its usual `openducktor` server. No runtime gets it in its global configuration. [Runtime integration guide](runtime-integration-guide.md#workflow-designer-server) gives the attachment and approval rules of each runtime.

The host sends the current built-in prompt of the role on start, resume, fork, and each turn.

## Startup

The server runs from the `@openducktor/mcp` command with `ODT_MCP_SERVER_MODE=workflows`.

1. Require `ODT_RUNTIME_KIND`, `ODT_WORKSPACE_ID`, `ODT_HOST_URL`, and a host token. Otherwise stop with an error that says that only a session that OpenDucktor starts can run the server.
2. Call `odt_workflows_mcp_ready`. Require the same bridge version and every tool name.
3. Start MCP stdio.
4. For a runtime with a caller binding (Antigravity), call `odt_workflows_mcp_connected` after `notifications/initialized`. The session start waits for this call.

The tool schemas have no `workspaceId`. The server adds the startup workspace and the native caller to each call.

## Caller check

The host resolves the caller to its root session. That session must be an active Workspace Session of the call workspace with the role `builtin:workflow-designer`. Otherwise the call fails before it reads or changes data, and the error tells the user to start a `Workflow designer` session.

## Tools

`ODT_WORKFLOW_DESIGNER_TOOLS` in `packages/contracts` defines each tool: its description, its input and result schemas, its `access` (`read`, `draft`, or `approval`), and its host handler `group`. Every tool list, listing hint, permission rule, and handler type comes from this record.

- `<verb>_workflow` acts on one whole workflow.
- `<verb>_workflow_<part>` changes one part of a draft. Live tasks see no change until `odt_publish_workflow`.
- `<verb>_role` changes a shared role. Every workflow that uses the role gets the change at once.

The listing marks the `read` tools with `readOnlyHint` and the `approval` tools with `destructiveHint`. Keep the descriptions and the field descriptions short: every turn of the session sends them to the model.

## Approval

The `approval` tools ask the user in every runtime: `odt_publish_workflow`, `odt_delete_workflow`, `odt_set_workflow_availability`, `odt_update_role`, and `odt_delete_role`. The user can approve once or reject. `ODT_WORKFLOW_DESIGNER_APPROVAL_TEXTS` gives the title and the effect that the approval cards and notifications show.

`odt_create_role` needs no approval, because a new role has no effect until a published workflow uses it. `odt_discard_workflow_draft` needs no approval, because no live task uses a draft.

## Edit rules

- An `odt_edit_workflow_*` call applies one batch in this order: add, update, rename, remove, then order. A bad item fails the whole batch, changes nothing, and names the cause.
- Content problems never stop a draft save. Each edit returns the current problems of the draft.
- The editor and the host use the same edit functions of `@openducktor/workflows`, so an agent edit gets the same IDs, linked removals, and canvas cleanup as a user edit. Agents never read or set canvas positions.
- An edit of the built-in workflow fails. Copy it with `odt_create_workflow` first.
- Each draft change sends `openducktor://workflow-library-changed` with `scope: "draft"`, so an open editor shows the change.

## Editor context block

A message from the chat of the workflow editor ends with the workflow that the editor shows. The user does not see the block. The designer prompt tells the agent how to read it.

```text
Add a QA state after Build

<openducktor_workflow_context version="1">{"workflowId":"product-delivery","name":"Product Delivery","source":"custom","hasDraft":true,"version":null}</openducktor_workflow_context>
```

- `workflowEditorChatContextSchema` in `packages/contracts` defines the JSON. `appendWorkflowEditorContext` writes the block, and `splitWorkflowEditorContext` reads it.
- Runtime history keeps the block, so version 1 is a durable format. A later format needs a new version, and the version 1 reader stays.
- `useAgentChatSend` adds the block with `decorateParts` after every other part and block of the message, so the block is always last. The reader accepts only a complete, valid block at the end of the text. Other text stays as it is.
- The transcript, the queued message views, the composer draft of an edit, and the session title leave the block out. Code that reads another block at the end of the message text removes this block first with `stripWorkflowEditorContextFromParts`.
- An edit of a queued message outside the workflow editor keeps the block of the original message, with `restoreWorkflowEditorContext`.

## Bridge errors

- Bad input fails with `ODT_TOOL_INPUT_INVALID` and lists each bad field in `issues`.
- Other failures fail with `ODT_HOST_BRIDGE_ERROR` and a message that names the cause and the next step.
- `odt_update_workflow` and the `odt_edit_workflow_*` tools accept a body of up to 2 MiB. The other tools keep the 1 MiB limit of the bridge.
