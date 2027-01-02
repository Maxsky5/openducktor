import {
  isOdtBrowserToolName,
  isOdtRoutineToolName,
  isOdtWorkflowDesignerReadOnlyToolName,
  ODT_HTML_PREVIEW_TOOL_NAME,
  type OdtToolName,
  type RuntimeDescriptor,
  type RuntimeKind,
} from "@openducktor/contracts";
import { retiredArtifactToolName, toOdtWorkflowToolDisplayName } from "@openducktor/core";
import { findRuntimeDefinition } from "../../lib/agent-runtime";
import { designerToolTitle } from "../messages/designer-tool-call";
import {
  ODT_TOOL_CARDS,
  readOdtToolName,
  readOdtWorkflowsToolCallName,
} from "../messages/odt-tool-call";
import { ROUTINE_TOOL_DISPLAY_NAMES } from "../messages/routine-tool-call";
import { SESSION_TOOL_DISPLAY_NAMES } from "../messages/session-tool-call";
import type { AgentChatTaskToolName, AgentChatRuntimePresentation } from "./agent-chat.types";

const BROWSER_TOOL_PREFIX = "odt_browser_";

/** The action of an `odt_browser_*` tool, such as `click`, or null for other tools. */
const readBrowserToolAction = (odtTool: OdtToolName): string | null =>
  isOdtBrowserToolName(odtTool) ? odtTool.slice(BROWSER_TOOL_PREFIX.length) : null;

const resolveTaskTool = (odtTool: OdtToolName | null): AgentChatTaskToolName | null => {
  switch (odtTool) {
    case "odt_create_task":
      return "create_task";
    case "odt_search_tasks":
      return "search_tasks";
    case "odt_update_task":
      return "update_task";
    default:
      return null;
  }
};

type PresentationInput = {
  runtimeDefinitions: RuntimeDescriptor[];
  runtimeKind: RuntimeKind | null;
};

// One presentation for each definition list and runtime, so `presentToolCall` keeps its identity
// from one chat to the next, and the row caches that key on it stay valid.
const presentations = new WeakMap<
  RuntimeDescriptor[],
  Map<RuntimeKind | null, AgentChatRuntimePresentation>
>();

export const resolveAgentChatRuntimePresentation = (
  input: PresentationInput,
): AgentChatRuntimePresentation => {
  let byRuntime = presentations.get(input.runtimeDefinitions);
  if (!byRuntime) {
    byRuntime = new Map();
    presentations.set(input.runtimeDefinitions, byRuntime);
  }
  const known = byRuntime.get(input.runtimeKind);
  if (known) return known;
  const presentation = buildRuntimePresentation(input);
  byRuntime.set(input.runtimeKind, presentation);
  return presentation;
};

const buildRuntimePresentation = ({
  runtimeDefinitions,
  runtimeKind,
}: PresentationInput): AgentChatRuntimePresentation => {
  const runtimeDefinition = runtimeKind
    ? findRuntimeDefinition(runtimeDefinitions, runtimeKind)
    : null;
  const workflowToolAliasesByCanonical = runtimeDefinition?.workflowToolAliasesByCanonical;

  return {
    runtimeKind,
    presentToolCall: (toolName, displayLabel) => {
      // A Workflow designer tool that changes a workflow or a role shows as a workflow step. A
      // tool that only reads shows one line.
      const workflowsTool = readOdtWorkflowsToolCallName(toolName);
      if (workflowsTool !== null) {
        const displayName = designerToolTitle(workflowsTool);
        return isOdtWorkflowDesignerReadOnlyToolName(workflowsTool)
          ? { kind: "regular", displayName }
          : { kind: "workflow", displayName, odtTool: null };
      }
      const odtTool = readOdtToolName(toolName);
      const taskTool = resolveTaskTool(odtTool);
      if (taskTool) {
        return { kind: "task", displayName: taskTool, taskTool };
      }
      if (odtTool === "odt_set_task_artifact") {
        return { kind: "artifact", operation: "set", displayName: "Set Artifact" };
      }
      if (odtTool === "odt_delete_task_artifact") {
        return { kind: "artifact", operation: "delete", displayName: "Delete Artifact" };
      }
      if (odtTool === "odt_read_task_artifacts") {
        return { kind: "regular", displayName: "read_task_artifacts" };
      }
      // A completed publication replaces this row with a preview. A failed or running call keeps
      // the regular row with this display name.
      if (odtTool === ODT_HTML_PREVIEW_TOOL_NAME) {
        return { kind: "regular", displayName: "HTML Preview" };
      }
      if (odtTool !== null && isOdtRoutineToolName(odtTool)) {
        const showsCard = odtTool === "odt_create_routine" || odtTool === "odt_update_routine";
        return {
          kind: showsCard ? "routine" : "regular",
          displayName: ROUTINE_TOOL_DISPLAY_NAMES[odtTool],
        };
      }
      const sessionToolName =
        odtTool === null ? undefined : SESSION_TOOL_DISPLAY_NAMES.get(odtTool);
      if (sessionToolName) {
        return { kind: "regular", displayName: sessionToolName };
      }
      const odtCard = odtTool === null ? undefined : ODT_TOOL_CARDS.get(odtTool);
      if (odtCard) {
        return { kind: "workflow", displayName: odtCard.displayName, odtTool };
      }
      // Browser tools act on web pages, so they show as browser actions, not workflow steps.
      const browserAction = odtTool === null ? null : readBrowserToolAction(odtTool);
      if (browserAction !== null) {
        return { kind: "browser", displayName: `Browser ${browserAction}`, action: browserAction };
      }
      const retiredTool = retiredArtifactToolName(toolName);
      const displayName =
        displayLabel?.trim() ||
        retiredTool?.slice(4) ||
        toOdtWorkflowToolDisplayName(toolName, workflowToolAliasesByCanonical);
      return retiredTool
        ? { kind: "workflow", displayName, odtTool }
        : { kind: "regular", displayName };
    },
    supportedApprovalReplyOutcomes:
      runtimeDefinition?.capabilities.approvals.supportedReplyOutcomes ?? null,
    supportsRunningCommandOutput:
      runtimeDefinition?.capabilities.optionalSurfaces.supportsRunningCommandOutput ?? false,
  };
};
