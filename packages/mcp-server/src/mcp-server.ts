import { McpServer, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, type RequestMeta } from "@modelcontextprotocol/sdk/types.js";
import {
  BROWSER_DESKTOP_VIEWPORT_WIDTH,
  readTaskArtifactsOutputSchema,
  ODT_BROWSER_TOOL_NAMES,
  ODT_BROWSER_TOOL_TIMEOUT_MS,
  ODT_SESSION_TOOL_NAMES,
  availableOdtTools,
  ODT_BROWSER_WAIT_DEFAULT_TIMEOUT_MS,
  ODT_EXTERNAL_MCP_TOOL_NAMES,
  ODT_READ_ONLY_TOOL_NAMES,
  ODT_ROUTINE_TOOL_NAMES,
  type OdtRoutineToolName,
  ODT_HOST_BRIDGE_RESPONSE_SCHEMAS,
  ODT_MCP_TOOL_NAMES,
  ODT_TOOL_SCHEMAS,
  type OdtBrowserToolName,
  type OdtSessionToolName,
  SESSION_WAIT_TIMEOUT_MS,
} from "@openducktor/contracts";
import type { z } from "zod";
import packageJson from "../package.json" with { type: "json" };
import {
  getListedToolInputSchema,
  getListedToolOutputSchema,
  type RegisteredToolName,
  WORKSPACE_BOUND_TOOL_NAMES,
} from "./listed-tool-schema";
import { type CallerToolName, OdtTaskStore, type PlainWorkspaceToolName } from "./odt-task-store";
import { currentServerProcess, type McpServerProcess } from "./server-process";
import { type OdtStoreContext, resolveStoreContext } from "./store-context";
import {
  mcpToolPayloadSchema,
  OdtToolError,
  type ToolResult,
  toBrowserToolResult,
  toTaskAssetsToolResult,
  toTaskArtifactsToolResult,
  toToolError,
  toToolResult,
  withModelSearchNext,
} from "./tool-results";

type RegisteredToolInputSchema = (typeof ODT_TOOL_SCHEMAS)[RegisteredToolName];
type ToolInput<InputSchema extends z.ZodObject> = z.output<InputSchema>;
type ToolOutput<Name extends RegisteredToolName> = z.output<
  (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[Name]
>;
type ToolOutputSchema =
  | typeof readTaskArtifactsOutputSchema
  | (typeof ODT_HOST_BRIDGE_RESPONSE_SCHEMAS)[RegisteredToolName];

type OdtToolDefinition<Name extends RegisteredToolName = RegisteredToolName> = {
  name: Name;
  description: string;
  outputSchema: ToolOutputSchema | undefined;
  register(
    server: McpServer,
    store: OdtTaskStore,
    options: { forbidWorkspaceIdInput: boolean },
  ): void;
};

type ToolConfiguration<InputSchema extends z.ZodObject> = {
  title: RegisteredToolName;
  description: string;
  inputSchema: InputSchema;
  outputSchema?: ToolOutputSchema;
};

type ToolDefinitionOptions<Name extends RegisteredToolName, InputSchema extends z.ZodObject> = {
  description: string;
  outputSchema?: ToolOutputSchema;
  /** `meta` is the `_meta` of the MCP request. */
  execute(
    store: OdtTaskStore,
    input: ToolInput<InputSchema>,
    meta: RequestMeta | undefined,
  ): Promise<ToolOutput<Name>>;
  nativeResult?: (payload: ToolOutput<Name>, requestId: string | number) => ToolResult;
};

const ALLOWED_TOOLS_ENV = "ODT_ALLOWED_TOOLS";
/**
 * Codex repeats the server instructions in front of each tool description, so they stay short. A
 * session that forbids workspaceId needs none: its tool schemas hide workspaceId, and each tool
 * describes itself.
 */
const WORKSPACE_SERVER_INSTRUCTIONS =
  "Pass a workspaceId from odt_list_workspaces when no startup workspace is set, or to use another workspace.";

const READ_ONLY_TOOL_NAMES = new Set<RegisteredToolName>(ODT_READ_ONLY_TOOL_NAMES);

export const createMcpServer = async (
  context: OdtStoreContext = {},
  serverProcess: McpServerProcess = currentServerProcess(),
): Promise<McpServer> => {
  const allowedToolNames = parseAllowedToolNames(serverProcess.env);
  const resolved = await resolveStoreContext(context, serverProcess);
  const store = new OdtTaskStore(resolved, serverProcess);
  const forbidWorkspaceIdInput =
    resolved.forbidWorkspaceIdInput === true && resolved.workspaceId !== undefined;

  const server = new McpServer(
    {
      name: "openducktor",
      version: packageJson.version,
    },
    {
      capabilities: { tools: {} },
      ...(!forbidWorkspaceIdInput && { instructions: WORKSPACE_SERVER_INSTRUCTIONS }),
    },
  );

  registerTools(server, store, {
    forbidWorkspaceIdInput,
    allowedToolNames: availableOdtTools(
      allowedToolNames,
      resolved.toolSupport ?? { subagents: false, routines: false },
    ),
    activeStatuses: resolved.activeStatuses,
    openCode: serverProcess.env.ODT_RUNTIME_KIND === "opencode",
  });
  return server;
};

/** Managed runtimes always list their tools. Other clients never get browser tools. */
const parseAllowedToolNames = (env: McpServerProcess["env"]): RegisteredToolName[] => {
  const raw = env[ALLOWED_TOOLS_ENV]?.trim();
  if (raw === undefined) {
    return [...ODT_EXTERNAL_MCP_TOOL_NAMES];
  }

  if (raw === "") return [];
  const toolNames = raw
    .split(",")
    .map((toolName) => toolName.trim())
    .filter((toolName) => toolName.length > 0);
  if (toolNames.length === 0) {
    throw new Error(`${ALLOWED_TOOLS_ENV} must list at least one tool when provided.`);
  }

  const parsedToolNames = new Set<RegisteredToolName>();
  for (const toolName of toolNames) {
    const registeredToolName = ODT_MCP_TOOL_NAMES.find((candidate) => candidate === toolName);
    if (!registeredToolName) {
      throw new Error(`${ALLOWED_TOOLS_ENV} contains unknown OpenDucktor MCP tool '${toolName}'.`);
    }
    parsedToolNames.add(registeredToolName);
  }

  return [...parsedToolNames];
};

type RegisteredToolInput = ToolInput<RegisteredToolInputSchema>;

const rejectForbiddenWorkspaceIdInput = (
  toolName: RegisteredToolName,
  input: RegisteredToolInput,
  options: { forbidWorkspaceIdInput: boolean },
): void => {
  if (
    options.forbidWorkspaceIdInput &&
    WORKSPACE_BOUND_TOOL_NAMES.has(toolName) &&
    Object.hasOwn(input, "workspaceId")
  ) {
    const message =
      "workspaceId is fixed by the startup workspace and is not allowed in tool input.";
    throw new OdtToolError({
      code: "ODT_WORKSPACE_SCOPE_VIOLATION",
      message: `Invalid arguments for tool ${toolName}: ${message}`,
      details: { toolName },
      issues: [
        {
          path: ["workspaceId"],
          code: "forbidden_workspace_id",
          message,
        },
      ],
    });
  }
};

const registerOdtTool = <
  Name extends RegisteredToolName,
  InputSchema extends RegisteredToolInputSchema,
>(
  server: McpServer,
  store: OdtTaskStore,
  name: Name,
  inputSchema: InputSchema,
  definition: ToolDefinitionOptions<Name, InputSchema>,
  outputSchema: ToolOutputSchema | undefined,
  options: { forbidWorkspaceIdInput: boolean },
): void => {
  const execute = async (
    input: ToolInput<InputSchema>,
    meta: RequestMeta | undefined,
    requestId: string | number,
  ): Promise<ToolResult> => {
    try {
      rejectForbiddenWorkspaceIdInput(name, input, options);
      const payload = await definition.execute(store, input, meta);
      return definition.nativeResult
        ? definition.nativeResult(payload, requestId)
        : toToolResult(mcpToolPayloadSchema.parse(payload));
    } catch (cause) {
      return toToolError(cause, name);
    }
  };
  // SAFETY: the MCP SDK parses tool input with the registered inputSchema before it calls this
  // handler, and its callback type cannot carry a generic schema, so the handler asserts the type.
  const handleInput: ToolCallback<z.ZodTypeAny> = async (input, extra) =>
    execute(input as ToolInput<InputSchema>, extra._meta, extra.requestId);
  const config: ToolConfiguration<InputSchema> = {
    title: name,
    description: definition.description,
    inputSchema,
  };
  if (outputSchema) {
    config.outputSchema = outputSchema;
  }

  server.registerTool<z.ZodTypeAny, z.ZodTypeAny>(name, config, handleInput);
};

const defineOdtTool = <Name extends RegisteredToolName>(
  name: Name,
  definition: ToolDefinitionOptions<Name, (typeof ODT_TOOL_SCHEMAS)[Name]>,
): OdtToolDefinition<Name> => {
  const outputSchema =
    definition.outputSchema ??
    (definition.nativeResult ? undefined : ODT_HOST_BRIDGE_RESPONSE_SCHEMAS[name]);

  return {
    name,
    description: definition.description,
    outputSchema,
    register: (server, store, options) =>
      registerOdtTool(
        server,
        store,
        name,
        ODT_TOOL_SCHEMAS[name],
        definition,
        outputSchema,
        options,
      ),
  };
};

const defineWorkspaceTool = <Name extends PlainWorkspaceToolName>(
  name: Name,
  definition: Omit<ToolDefinitionOptions<Name, (typeof ODT_TOOL_SCHEMAS)[Name]>, "execute">,
): OdtToolDefinition<Name> =>
  defineOdtTool(name, {
    ...definition,
    execute: (store, input) => store.callWorkspaceTask(name, input),
  });

const defineCallerTool = <Name extends CallerToolName>(
  name: Name,
  definition: Omit<ToolDefinitionOptions<Name, (typeof ODT_TOOL_SCHEMAS)[Name]>, "execute">,
): OdtToolDefinition<Name> =>
  defineOdtTool(name, {
    ...definition,
    execute: (store, input, meta) => store.callWithCaller(name, input, meta),
  });

type ListedOdtTool = Pick<OdtToolDefinition, "name" | "description" | "outputSchema">;

type ListedToolDefinition = {
  name: RegisteredToolName;
  title: string;
  description: string;
  inputSchema: ReturnType<typeof getListedToolInputSchema>;
  outputSchema?: ReturnType<typeof getListedToolOutputSchema>;
  annotations?: { readOnlyHint: true };
};

type ListingOptions = {
  forbidWorkspaceIdInput: boolean;
  activeStatuses: readonly string[];
  openCode: boolean;
};

const toListedToolDefinition = (
  tool: ListedOdtTool,
  options: ListingOptions,
): ListedToolDefinition => {
  const definition: ListedToolDefinition = {
    name: tool.name,
    title: tool.name,
    description: tool.description,
    inputSchema: getListedToolInputSchema(tool.name, {
      hideWorkspaceId: options.forbidWorkspaceIdInput,
      activeStatuses: options.activeStatuses,
    }),
  };
  if (tool.outputSchema) {
    definition.outputSchema = getListedToolOutputSchema(tool.outputSchema);
  }
  if (READ_ONLY_TOOL_NAMES.has(tool.name)) {
    definition.annotations = { readOnlyHint: true };
  }
  return definition;
};

/** The listed tools of servers with a fixed workspace, and of servers that take a `workspaceId`. */
const boundListings = new Map<RegisteredToolName, ListedToolDefinition>();
const openListings = new Map<RegisteredToolName, ListedToolDefinition>();

/**
 * The conversion of the schemas is the main cost of a server, so the servers of one process share
 * the listed tools. `odt_search_tasks` names the states of the host workflows, which can change.
 */
const listedToolDefinition = (
  tool: ListedOdtTool,
  options: ListingOptions,
): ListedToolDefinition => {
  if (tool.name === "odt_search_tasks") return toListedToolDefinition(tool, options);
  if (tool.name === "odt_start_subagent" && options.openCode) {
    return toListedToolDefinition(
      { ...tool, description: tool.description + " In OpenCode call this tool outside execute." },
      options,
    );
  }
  const listings = options.forbidWorkspaceIdInput ? boundListings : openListings;
  const known = listings.get(tool.name);
  if (known) return known;
  const definition = toListedToolDefinition(tool, options);
  listings.set(tool.name, definition);
  return definition;
};

const installVisibleToolListHandler = (
  server: McpServer,
  tools: readonly ListedOdtTool[],
  options: ListingOptions,
): void => {
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: tools.map((tool) => listedToolDefinition(tool, options)),
  }));
};

const BROWSER_TOOL_DESCRIPTIONS = {
  odt_browser_list:
    "List the browser tabs that this session can use: its agent tabs and the user tabs that the user shares.",
  odt_browser_open: "Open a new agent tab at an http or https URL. Returns its tabId.",
  odt_browser_navigate: "Load a url in a tab, or run a history action. Give one of them.",
  odt_browser_close: "Close one of your agent tabs.",
  odt_browser_snapshot:
    "Read the accessibility tree of a tab with element refs such as e12. Take a new snapshot when a ref is stale.",
  odt_browser_click: "Click an element ref.",
  odt_browser_hover: "Move the pointer over an element ref.",
  odt_browser_type: "Replace the text of a field ref.",
  odt_browser_press: "Press a key or key combination in the focused element of a tab.",
  odt_browser_select: "Pick options of a <select> element ref.",
  odt_browser_scroll:
    "Scroll an element ref into view, or scroll the page by deltaX and deltaY pixels.",
  odt_browser_set_viewport: `Set the page size of a tab: width with an optional height, or fitPanel: true to fit the panel again. New agent tabs start ${BROWSER_DESKTOP_VIEWPORT_WIDTH} px wide. Without a height, the page takes the height of its panel, or the default height when no panel shows it.`,
  odt_browser_screenshot:
    "Capture the whole page viewport, also the part that the panel clips, or one element ref as an image.",
  odt_browser_console: "Read the console messages and uncaught errors of a tab.",
  odt_browser_wait: `Wait until a tab shows text or an element ref, reaches a url, or reaches a load state. Give at most one; the default is the load state. timeoutMs: default ${ODT_BROWSER_WAIT_DEFAULT_TIMEOUT_MS}, at most ${ODT_BROWSER_TOOL_TIMEOUT_MS}.`,
  odt_browser_dialog:
    "Accept or dismiss the open JavaScript dialog of a tab. promptText answers a prompt dialog.",
} satisfies Record<OdtBrowserToolName, string>;

const defineBrowserTool = (name: OdtBrowserToolName): OdtToolDefinition<OdtBrowserToolName> =>
  defineCallerTool(name, {
    description: BROWSER_TOOL_DESCRIPTIONS[name],
    nativeResult: toBrowserToolResult,
  });

/** Adapted from the T3 Code thread tools: `t3_thread_list`, `_read`, `_send`, and `_wait`. */
const SESSION_TOOL_DESCRIPTIONS = {
  odt_list_sessions:
    "List task sessions, chats and used side chats, newest activity first. Each side chat gives its parent in `sideChat.parentLink`. Page with `cursor`. Use `odt_list_workspaces` to find other workspaces and `link` to reach their sessions.",
  odt_read_session:
    "Newest page first. Page back with beforePosition or forward with afterPosition from -1. Resume cut text with messageId and textOffset=nextTextOffset. Cite link verbatim.",
  odt_send_session_message:
    'Message only on request. Subagents take a full session link and literal text. Results arrive automatically. Ordinary sessions resolve a leading /command, $skill, @path or @"path with spaces". Default starts or queues. Use steer to update running work without commands.',
  odt_wait_session_reply: `Ordinary sessions only. Never call for subagents. Wait up to ${SESSION_WAIT_TIMEOUT_MS / 1000}s per sendId. Repeat only on still_working.`,
} satisfies Record<OdtSessionToolName, string>;

const defineSessionTool = (name: OdtSessionToolName): OdtToolDefinition<OdtSessionToolName> =>
  defineCallerTool(name, {
    description: SESSION_TOOL_DESCRIPTIONS[name],
  });

const ROUTINE_TOOL_DESCRIPTIONS = {
  odt_list_routines:
    "List the Routines of this workspace. Long prompts are cut. Pass routineId for one full Routine.",
  odt_create_routine:
    "Create an OpenDucktor Routine: a prompt that starts a new session on a schedule. Only on user request. Never use the scheduler of the harness for a Routine. The call asks the user to approve, so do not ask first. Send an optional field only if the user names its value. Defaults: local time, this model and runner, a new worktree for each run, the last 5 sessions.",
  odt_update_routine:
    "Change, pause or resume a Routine. Only on user request. The call asks the user to approve. Send only what changes, in one call.",
  odt_delete_routine:
    "Delete a Routine and its history. Only on user request. The call asks the user to approve.",
} satisfies Record<OdtRoutineToolName, string>;

const defineRoutineTool = (name: OdtRoutineToolName): OdtToolDefinition<OdtRoutineToolName> =>
  defineCallerTool(name, {
    description: ROUTINE_TOOL_DESCRIPTIONS[name],
    // The listed output schema of a Routine is long and guides no call. The bridge validates it.
    nativeResult: (payload) => toToolResult(mcpToolPayloadSchema.parse(payload)),
  });

const ODT_TOOL_DEFINITIONS = [
  defineCallerTool("odt_create_task", {
    description: "Create a task, feature, or bug, and return its summary.",
  }),
  defineWorkspaceTool("odt_search_tasks", {
    description:
      "Search active tasks. Filters match exactly, title matches a substring, and a task must have all tags. Returns task summaries without descriptions; call odt_read_task for full details.",
  }),
  defineWorkspaceTool("odt_read_task", {
    description:
      "Read one task's fields including its description, workflow artifact states, and current artifact metadata. Call it first.",
  }),
  defineWorkspaceTool("odt_read_task_assets", {
    description:
      "Read description images of a task as image content, in request order. A batch is at most 20 MiB. The call fails when an asset is unavailable.",
    nativeResult: toTaskAssetsToolResult,
  }),
  defineWorkspaceTool("odt_read_task_artifacts", {
    description:
      "Read artifact content by code. Get the workflow and free artifact codes from odt_read_task.",
    nativeResult: toTaskArtifactsToolResult,
    outputSchema: readTaskArtifactsOutputSchema,
  }),
  defineOdtTool("odt_set_task_artifact", {
    description:
      "Save an artifact by code from odt_read_task. Workflow artifacts use Markdown, and a review artifact requires one of its verdicts. Set mediaType for a free artifact's format.",
    execute: (store, input, meta) => store.setTaskArtifact(input, meta),
  }),
  defineCallerTool("odt_delete_task_artifact", {
    description:
      "Delete a free artifact by its stable code. This cannot delete workflow artifacts or change task status.",
  }),
  defineCallerTool("odt_update_task", {
    description:
      "Update fields of one task. Omitted fields stay. An empty description or labels clears it. It never changes status or artifacts.",
  }),
  defineCallerTool("odt_apply_workflow_event", {
    description:
      "Send a workflow event of the task. Use only an event that your role instructions list, and add a note when they require one.",
  }),
  defineCallerTool("odt_set_pull_request", {
    description:
      "Save the pull request of a task by its number, after you create or update it. The host reads its details from the repository provider.",
  }),
  defineCallerTool("odt_publish_html", {
    description:
      "Show HTML in this session. Pass html or path. Local images embed automatically. HTTPS and data URLs work. Omit outer card, border, title, and side padding. Let content set height; viewport heights resolve to 800px. Use theme variables like --foreground, --muted-foreground, and --card. No navigation, popups, or dialogs.",
  }),
  ...ODT_BROWSER_TOOL_NAMES.map(defineBrowserTool),
  defineOdtTool("odt_list_workspaces", {
    description: "List the OpenDucktor workspaces, one repository each.",
    execute: (store) => store.listWorkspaces(),
  }),
  ...ODT_SESSION_TOOL_NAMES.map(defineSessionTool),
  defineOdtTool("odt_list_subagent_models", {
    description:
      "Never verify a complete model mention. Search by model name or ID alone in query. Use only explicit filters. Keep them when paging.",
    execute: async (store, input, meta) =>
      withModelSearchNext(
        input,
        await store.callWithCaller("odt_list_subagent_models", input, meta),
      ),
  }),
  defineCallerTool("odt_start_subagent", {
    description:
      "Start one child per model in the shared checkout. It sees only prompt. Continue existing work via odt_send_session_message.",
    // The MCP output schema must be an object. The bridge validates the tagged reply union.
    nativeResult: (payload) => toToolResult(mcpToolPayloadSchema.parse(payload)),
  }),
  defineCallerTool("odt_get_subagent", {
    description:
      "Inspect a direct child only on request, question or error. Defaults to latest run.",
  }),
  defineCallerTool("odt_answer_subagent_question", {
    description:
      "Answer only from task or user instructions. One array per question in order. Use option value, else label.",
  }),
  defineCallerTool("odt_stop_subagent", {
    description: "Cancel child and descendants. Keeps results and edits.",
  }),
  ...ODT_ROUTINE_TOOL_NAMES.map(defineRoutineTool),
] satisfies readonly OdtToolDefinition[];

const registerTools = (
  server: McpServer,
  store: OdtTaskStore,
  options: ListingOptions & { allowedToolNames: readonly RegisteredToolName[] },
): void => {
  const allowedToolNames = new Set(options.allowedToolNames);
  const registeredTools: ListedOdtTool[] = [];

  for (const tool of ODT_TOOL_DEFINITIONS) {
    if (!allowedToolNames.has(tool.name)) {
      continue;
    }

    tool.register(server, store, options);
    registeredTools.push(tool);
  }

  installVisibleToolListHandler(server, registeredTools, options);
};
