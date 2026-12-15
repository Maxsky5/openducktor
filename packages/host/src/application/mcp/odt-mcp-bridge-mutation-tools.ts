import {
  type ApplyWorkflowEventResult,
  ODT_HOST_BRIDGE_RESPONSE_SCHEMAS,
  ODT_TOOL_SCHEMAS,
  odtCallerSchema,
} from "@openducktor/contracts";
import {
  type OdtForwardedTaskToolName,
  type OdtRequestCaller,
} from "@openducktor/contracts/runner-link";
import { agentEventDenial } from "@openducktor/workflows";
import { Effect } from "effect";
import { type JSONType, z } from "zod";
import { TaskPolicyError } from "../../domain/task";
import { HostValidationError } from "../../effect/host-errors";
import { executeSetTaskArtifact, executeDeleteTaskArtifact } from "./odt-mcp-artifact-tools";
import {
  buildTaskUpdatePatch,
  mapPublicTask,
  mapTaskSummary,
  parseResponse,
  parseToolInput,
} from "./odt-mcp-bridge-model";
import {
  type OdtMcpBridgeError,
  type OdtMcpMutationToolName,
  type OdtMcpRunnerToolContext,
  type OdtMcpToolContext,
  resolveTaskCaller,
  resolveMutationCaller,
} from "./odt-mcp-bridge-tool-context";

const RESPONSE_SCHEMAS = ODT_HOST_BRIDGE_RESPONSE_SCHEMAS;

type OdtMcpMutationToolResult = z.output<
  (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[OdtMcpMutationToolName]
>;

/** The mutation tools that the server runs. `odt_publish_html` runs where the files are. */
export type OdtMcpForwardedMutationToolName = Extract<
  OdtMcpMutationToolName,
  OdtForwardedTaskToolName
>;

/** `caller` is the caller that the runner sent with the call. Only some tools take one. */
type OdtMcpMutationHandler = (
  context: OdtMcpToolContext,
  input: JSONType,
  caller: OdtRequestCaller,
) => Effect.Effect<OdtMcpMutationToolResult, OdtMcpBridgeError>;

export const executeOdtMcpMutationTool = (
  context: OdtMcpToolContext,
  toolName: OdtMcpForwardedMutationToolName,
  input: JSONType,
  caller: OdtRequestCaller,
): Effect.Effect<OdtMcpMutationToolResult, OdtMcpBridgeError> =>
  MUTATION_HANDLERS[toolName](context, input, caller);

const executeCreateTask: OdtMcpMutationHandler = (context, input, caller) =>
  Effect.gen(function* () {
    const { workspaceScopeForWorkspace, taskService } = context;
    const parsed = yield* parseToolInput(
      "odt_create_task",
      ODT_TOOL_SCHEMAS.odt_create_task,
      input,
    );
    const { workspaceId } = yield* workspaceScopeForWorkspace(parsed.workspaceId ?? "");
    yield* resolveMutationCaller(context, caller, workspaceId);
    const created = yield* taskService.createTask({
      workspaceId,
      task: {
        title: parsed.title,
        issueType: parsed.issueType,
        priority: parsed.priority,
        description: parsed.description,
        labels: parsed.labels,
      },
    });
    return yield* parseResponse(
      "odt_create_task",
      RESPONSE_SCHEMAS.odt_create_task,
      mapTaskSummary(created),
    );
  });

const executeUpdateTask: OdtMcpMutationHandler = (context, input, caller) =>
  Effect.gen(function* () {
    const { taskScopeForWorkspace, taskService } = context;
    const parsed = yield* parseToolInput(
      "odt_update_task",
      ODT_TOOL_SCHEMAS.odt_update_task,
      input,
    );
    const { workspaceId, task } = yield* taskScopeForWorkspace(
      parsed.workspaceId ?? "",
      parsed.taskId,
    );
    yield* resolveMutationCaller(context, caller, workspaceId);
    const patch = buildTaskUpdatePatch(task, parsed);
    if (Object.keys(patch).length === 0) {
      return yield* parseResponse(
        "odt_update_task",
        RESPONSE_SCHEMAS.odt_update_task,
        mapTaskSummary(task),
      );
    }
    const updated = yield* taskService.updateTask({
      workspaceId,
      taskId: task.id,
      patch,
    });
    return yield* parseResponse(
      "odt_update_task",
      RESPONSE_SCHEMAS.odt_update_task,
      mapTaskSummary(updated),
    );
  });

/**
 * Sends an agent event of the task workflow. A managed task session may send only the events that
 * its role may send, for its own task. A user client may send every agent event.
 */
const executeApplyWorkflowEvent: OdtMcpMutationHandler = (context, input, caller) =>
  Effect.gen(function* () {
    const parsed = yield* parseToolInput(
      "odt_apply_workflow_event",
      ODT_TOOL_SCHEMAS.odt_apply_workflow_event,
      input,
    );
    const { workspaceId, task } = yield* context.taskScopeForWorkspace(
      parsed.workspaceId ?? "",
      parsed.taskId,
    );
    const owner = yield* resolveTaskCaller(
      context,
      caller,
      parsed.workspaceId ?? "",
      task.id,
      "send workflow events",
    );
    const workflow = context.taskWorkflows.forReference(task.workflow);
    const denial = agentEventDenial(
      workflow,
      parsed.eventId,
      owner?.kind === "task" ? owner.role : undefined,
      parsed.note,
    );
    if (denial?.kind === "not_agent_event") {
      return yield* TaskPolicyError.policy(
        `Task workflow "${workflow.definition.id}" has no agent event ${parsed.eventId}. Use an event that your role instructions list.`,
      );
    }
    if (denial?.kind === "role_cannot_send") {
      const allowed = workflow.agentEvents(denial.roleId).map(({ id }) => id);
      return yield* TaskPolicyError.policy(
        `The ${denial.roleId} role cannot send ${parsed.eventId}. ${allowed.length > 0 ? `Use ${allowed.join(", ")}.` : "The role has no workflow events."}`,
      );
    }
    if (denial?.kind === "note_required") {
      return yield* new HostValidationError({
        field: "note",
        message: `${parsed.eventId} requires a note. Say why you send the event.`,
      });
    }
    const scope = { workspaceId, taskId: task.id };
    const updated = yield* context.taskService.applyAgentEvent({
      ...scope,
      eventId: parsed.eventId,
    });
    const response: ApplyWorkflowEventResult = {
      task: mapPublicTask(updated),
      eventId: parsed.eventId,
    };
    if (parsed.note !== undefined) response.note = parsed.note;
    return yield* parseResponse(
      "odt_apply_workflow_event",
      RESPONSE_SCHEMAS.odt_apply_workflow_event,
      response,
    );
  });

const executeSetPullRequest: OdtMcpMutationHandler = (context, input, caller) =>
  Effect.gen(function* () {
    const { taskScopeForWorkspace, taskService } = context;
    const parsed = yield* parseToolInput(
      "odt_set_pull_request",
      ODT_TOOL_SCHEMAS.odt_set_pull_request,
      input,
    );
    const { workspaceId, task } = yield* taskScopeForWorkspace(
      parsed.workspaceId ?? "",
      parsed.taskId,
    );
    yield* resolveMutationCaller(context, caller, workspaceId);
    const pullRequest = yield* taskService.linkPullRequest({
      workspaceId,
      taskId: task.id,
      number: parsed.number,
    });
    const updated = yield* context.taskForWorkspace(workspaceId, task.id);
    return yield* parseResponse("odt_set_pull_request", RESPONSE_SCHEMAS.odt_set_pull_request, {
      task: mapPublicTask(updated),
      pullRequest,
    });
  });

const publishHtmlBodySchema = z.record(z.string(), z.json());

/**
 * Publishes an HTML preview of the calling session. It reads local files, so it runs where the
 * runtime runs, with the native caller that the MCP server adds to the body.
 */
export const executePublishHtml = (
  context: Pick<OdtMcpRunnerToolContext, "sessionHtmlPreviews">,
  body: JSONType,
) =>
  Effect.gen(function* () {
    const { caller: rawCaller, ...toolBody } = yield* parseToolInput(
      "odt_publish_html",
      publishHtmlBodySchema,
      body,
    );
    const caller = yield* parseToolInput("odt_publish_html", odtCallerSchema, rawCaller ?? null);
    const parsed = yield* parseToolInput(
      "odt_publish_html",
      ODT_TOOL_SCHEMAS.odt_publish_html,
      toolBody,
    );
    if (parsed.workspaceId === undefined) {
      return yield* new HostValidationError({
        field: "workspaceId",
        message: "odt_publish_html needs the workspaceId of the calling session.",
      });
    }
    const source =
      parsed.path !== undefined
        ? ({ kind: "path", path: parsed.path } as const)
        : ({ kind: "html", html: parsed.html ?? "", baseDir: parsed.baseDir } as const);
    const published = yield* context.sessionHtmlPreviews.publish({
      workspaceId: parsed.workspaceId,
      caller,
      title: parsed.title,
      source,
    });
    return yield* parseResponse("odt_publish_html", RESPONSE_SCHEMAS.odt_publish_html, published);
  });

const MUTATION_HANDLERS = {
  odt_set_task_artifact: executeSetTaskArtifact,
  odt_delete_task_artifact: executeDeleteTaskArtifact,

  odt_create_task: executeCreateTask,
  odt_update_task: executeUpdateTask,
  odt_apply_workflow_event: executeApplyWorkflowEvent,
  odt_set_pull_request: executeSetPullRequest,
} satisfies Record<OdtMcpForwardedMutationToolName, OdtMcpMutationHandler>;
