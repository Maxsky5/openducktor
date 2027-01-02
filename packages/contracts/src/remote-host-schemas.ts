import type { HostCommandInputRecord } from "./host-command-contracts";
import { z } from "zod";

export const MEDIA_PREVIEW_CAPABILITY = "filesystem.media_stream.v1";
/** The host serves `filesystem_prepare_file_download` and file downloads through media streams. */
export const FILE_DOWNLOAD_CAPABILITY = "filesystem.file_download.v1";
export const EXTERNAL_FILE_STREAMS_CAPABILITY = "filesystem.external_streams.v1";
export const REMOTE_SUBAGENTS_CAPABILITY = "session.subagents.v1";
/**
 * The host keeps model choices and global default models for all runners. It serves
 * `model_settings_read` and `model_settings_update`, and publishes `model-settings-changed`.
 */
export const REMOTE_MODEL_SETTINGS_CAPABILITY = "model.settings.v1";
export const REMOTE_SIDE_CHATS_CAPABILITY = "session.side_chats.v1";
export const REMOTE_SIDE_CHAT_TITLES_CAPABILITY = "session.side_chat_titles.v1";
/**
 * The host keeps session snoozes, serves `session_snoozes_list`, `session_snooze_set`, and
 * `session_snooze_wake`, publishes `session_snooze_changed`, and reads `notifications.snoozeEnded`.
 */
export const REMOTE_SESSION_SNOOZE_CAPABILITY = "session.snooze.v1";
/**
 * The host links pull requests to Workspace Sessions from their branch, serves
 * `workspace_session_set_pull_request_merge_action`, and reads `git.sessionPullRequestMergeAction`,
 * `notifications.sessionAutoArchived`, and `notifications.sessionAutoArchiveBlocked`.
 */
export const REMOTE_SESSION_PULL_REQUESTS_CAPABILITY = "session.pull_requests.v1";
/**
 * The host runs terminals and web pages for the draft of a new Workspace Session. It accepts
 * `draft` on `terminal_create`, `browser_tab_open`, and `browser_tab_start`, accepts `sessionId`
 * and `firstMessageComments` on `workspace_session_launch`, and serves
 * `workspace_session_draft_busy_terminals`, `workspace_session_draft_release`, and
 * `workspace_session_first_message_comments`.
 */
export const REMOTE_SESSION_DRAFT_TOOLS_CAPABILITY = "session.draft_tools.v1";
export const REMOTE_BROWSER_CAPABILITY = "browser.remote.v1";

export const RUNNER_TRANSFER_CAPABILITY = "runner.transfer.v1";
export const REMOTE_PROTOCOL_VERSION = 25;
export const REMOTE_RUNNERS_CAPABILITY = "runners.manage.v1";
export const REMOTE_CHECKOUTS_CAPABILITY = "checkouts.manage.v1";
export const REMOTE_WORKFLOW_SOURCE_CAPABILITY = "workflow.source.v1";
export const REMOTE_STREAMS_CAPABILITY = "resources.streams.v1";
export const REMOTE_PROCESSES_CAPABILITY = "processes.v1";
export const REMOTE_AGGREGATE_USAGE_CAPABILITY = "usage.aggregate.v1";
export const USAGE_SOURCES_CAPABILITY = "usage.sources.v1";
/** The host reads `targetRunnerId` and `readyRunners` on `usage_report_read`. */
export const REMOTE_USAGE_RUNNERS_CAPABILITY = "usage.runners.v1";
/**
 * The host serves `runner_resources_read` and reads `notifications.runnerResourcesLow`. The server
 * and each runner advertise it separately.
 */
export const RUNNER_RESOURCES_CAPABILITY = "runner.resources.v1";
export const REMOTE_RUNNER_FAVORITES_CAPABILITY = "model.runner_favorites.v1";
export const REMOTE_SIDE_CHAT_START_ID_CAPABILITY = "session.side_chat_start_id.v1";
/**
 * The host serves `workspace_clone_repositories_list`, the `azure_organization_connection_*`
 * commands, and `gitlab_accounts_list` without an instance URL.
 */
export const REMOTE_CLONE_REPOSITORIES_CAPABILITY = "workspace.cloneRepositories.v1";

export const TASK_WORKTREE_RESTORE_CAPABILITY = "task.restore_worktree.v1";
export const GIT_FILE_PATCH_CAPABILITY = "git.file_patch.v1";
export const REMOTE_RUNNER_CAPABILITIES = [
  RUNNER_TRANSFER_CAPABILITY,
  TASK_WORKTREE_RESTORE_CAPABILITY,
  GIT_FILE_PATCH_CAPABILITY,
  REMOTE_RUNNERS_CAPABILITY,
  REMOTE_CHECKOUTS_CAPABILITY,
  REMOTE_WORKFLOW_SOURCE_CAPABILITY,
  REMOTE_STREAMS_CAPABILITY,
  REMOTE_PROCESSES_CAPABILITY,
  REMOTE_AGGREGATE_USAGE_CAPABILITY,
  USAGE_SOURCES_CAPABILITY,
  REMOTE_USAGE_RUNNERS_CAPABILITY,
  RUNNER_RESOURCES_CAPABILITY,
  REMOTE_RUNNER_FAVORITES_CAPABILITY,
  REMOTE_SIDE_CHAT_START_ID_CAPABILITY,
  REMOTE_CLONE_REPOSITORIES_CAPABILITY,
] as const;
export const REMOTE_BASELINE_CAPABILITIES = [
  "host.work.v1",
  "host.channel.v1",
  "agent.live.v1",
  "terminal.v3",
  "work.resources.v1",
] as const;
/** The host answers a channel `probe` with a null result without running a command. */
export const REMOTE_HOST_CHANNEL_PROBE_CAPABILITY = "host.channel_probe.v1";
/** The channel upgrade can carry the initial events.open request. */
export const REMOTE_HOST_CHANNEL_OPEN_CAPABILITY = "host.channel_open.v1";
export const REMOTE_MESSAGE_QUEUE_DISMISS_CAPABILITY = "agent.queue_dismiss.v1";

/**
 * The optional capability of a host that reads `toolDetails: "on_demand"` in a session history
 * read and serves `agent_runtime_load_session_tool_part`. A remote client asks for compact history
 * only from such a host, because an older host rejects the unknown input field.
 */
export const REMOTE_HISTORY_TOOL_DETAILS_CAPABILITY = "history.tool_details.v1";
/**
 * The optional capability of a host that serves `agent_runtime_load_session_history_page` for
 * tail-first byte-budgeted compact transcript pagination.
 */
export const REMOTE_COMPACT_HISTORY_PAGES_CAPABILITY = "history.compact_pages.v1";
/**
 * The optional capability of a host that reads `content: "subagents"` in a session history read. A
 * remote client asks for subagent-only history only from such a host, because an older host
 * rejects the unknown input field.
 */
export const REMOTE_HISTORY_SUBAGENTS_CAPABILITY = "history.subagents.v1";
/** A client can receive a task list with shared workflow projections. */
export const REMOTE_COMPACT_TASK_LIST_CAPABILITY = "tasks.shared_workflow.v1";
/**
 * The optional capability of a host that stores published session HTML previews and serves
 * `session_html_preview_read`.
 */
export const REMOTE_SESSION_HTML_PREVIEWS_CAPABILITY = "session.html_previews.v1";
/**
 * The optional capability of a host that serves `session_directory_list` and runs the session
 * tools. Clients offer session mentions and session link chips only with it.
 */
export const REMOTE_SESSION_MENTIONS_CAPABILITY = "session.mentions.v1";
/**
 * The optional capability of a host that accepts `context` on `session_directory_list` for
 * context-aware `@` session autocomplete ranking.
 */
export const REMOTE_SESSION_DIRECTORY_CONTEXT_CAPABILITY = "session.directory_context.v1";
/** The host serves the agent asset commands: skills, subagents, and MCP servers of each runtime. */
export const REMOTE_AGENT_ASSETS_CAPABILITY = "agent.assets.v1";
/**
 * The optional capability of a host that keeps a page size for each browser tab, reports it in
 * `BrowserTabSummary.viewport`, and serves `browser_tab_set_viewport`.
 */
export const REMOTE_BROWSER_VIEWPORT_CAPABILITY = "browser.viewport.v1";
/** The host serves `repo_pull_requests_search`. */
export const REMOTE_PULL_REQUEST_SEARCH_CAPABILITY = "git.pull_request_search.v1";
/**
 * The optional capability of a host that has the built-in Workflow designer role and reads
 * `expectedDraftUpdatedAtMs` and `expectedLatestVersion` in `workflow_draft_save`. A client sends either only to such a host,
 * because an older host rejects the unknown role ID and input fields.
 */
export const REMOTE_WORKFLOW_DESIGNER_CAPABILITY = "workflows.designer.v1";
/**
 * The optional capability of a host that serves named runtime profiles and accepts
 * `runtimeProfileId` fields on profile-aware commands and settings patches.
 */
export const REMOTE_RUNTIME_PROFILES_CAPABILITY = "runtime.profiles.v1";
/**
 * The optional capability of a host that reads and writes the shared files of a checkout:
 * `workspace_get_shared_repo_settings`, `workspace_save_shared_repo_settings`,
 * `workspace_set_shared_repo_settings_trust`, `workflow_repository_save`,
 * `workflow_repository_versions`, and `workflow_repository_remove`.
 */
export const REMOTE_SHARED_REPO_FILES_CAPABILITY = "repository.shared_files.v1";
/** The host serves per-session MCP server options, overrides, and live session MCP inspection. */
export const REMOTE_SESSION_MCP_CAPABILITY = "session.mcp_servers.v1";
/** The host predicts the next prompt of a session and accepts the `chat.composerPredictions` setting. */
export const REMOTE_COMPOSER_PREDICTIONS_CAPABILITY = "session.composer_predictions.v1";
/** The host accepts the `chat.toolGroupVisibleCalls` setting. */
export const REMOTE_TOOL_GROUP_VISIBLE_CALLS_CAPABILITY = "chat.tool_group_visible_calls.v1";
/** The host serves `get_theme`, which reads the theme without a runner. */
export const REMOTE_THEME_READ_CAPABILITY = "theme.read.v1";
/**
 * The host updates default target branches automatically. It reads `branchAutoUpdate` in workspace
 * settings and in `workspace_provider_setup_commit`, and serves `branch_auto_update_status_get` and
 * `branch_auto_update_run`.
 */
export const REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY = "workspace.branch_auto_update.v1";
/**
 * The optional capability of a client that shows No project, and of a host that runs it. The host
 * accepts the `session_folder` launch location, `removeSessionFolder` on
 * `workspace_session_archive`, and No project in `workspace_select`. It removes No project and its
 * sessions from the data of a client without the capability.
 */
export const REMOTE_NO_PROJECT_CAPABILITY = "workspace.no_project.v1";
export const REMOTE_CONNECTION_HEADER = "x-openducktor-connection-id";
/** A remote host refuses a command reply that is larger than this limit. */
export const REMOTE_MAX_REPLY_BYTES = 32 * 1024 * 1024;
/** The port that remote control offers first. The host keeps the port of each enable. */
export const DEFAULT_REMOTE_PORT = 14328;
export const REMOTE_PAIRING_CODE_LIFETIME_MS = 300_000;
export const REMOTE_SOCKET_CONNECTION_PREFIX = "openducktor-connection.";
export const REMOTE_SOCKET_AUTHORIZATION_PREFIX = "openducktor-authorization.";
export const REMOTE_HTTP_WARNING = "HTTP is not encrypted. Use a trusted private network or HTTPS.";
export const REMOTE_HTTP_DETAILS =
  "Anyone who intercepts a pairing code or access credential can control this host and read its data.";
export const remoteClientKindSchema = z.enum(["browser", "desktop", "mobile"]);
/** A six-digit pairing code, with leading zeroes. */
export const remotePairingCodeSchema = z.string().regex(/^\d{6}$/);
/** The token of one negotiated connection. */
export const remoteConnectionTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** The saved access token of a paired client: its client ID, a dot, and the secret. */
export const remoteAuthorizationTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/);
const BEARER_PREFIX = "Bearer ";
/** The client ID and the secret of a saved access token, or null for another format. */
export const parseRemoteAuthorizationToken = (
  token: string,
): { clientId: string; secret: string } | null => {
  if (!remoteAuthorizationTokenSchema.safeParse(token).success) return null;
  const dot = token.indexOf(".");
  return { clientId: token.slice(0, dot), secret: token.slice(dot + 1) };
};
/** The token of a `Bearer` authorization header when it matches `schema`. */
export const readBearerToken = (
  header: string | null | undefined,
  schema: z.ZodString,
): string | undefined => {
  if (!header?.startsWith(BEARER_PREFIX)) return undefined;
  const parsed = schema.safeParse(header.slice(BEARER_PREFIX.length));
  return parsed.success ? parsed.data : undefined;
};
export const remoteAuthorizationSchema = z.object({
  hostId: z.string().uuid(),
  clientId: z.string().uuid(),
  token: remoteAuthorizationTokenSchema,
});

export const remoteHostDescriptorSchema = z.object({
  shell: z.enum(["electron", "web"]),
  /** The server that binds runner credentials. A client approval can have a separate host ID. */
  serverId: z.uuid().optional(),
  appVersion: z.string().min(1),
  hostInstanceId: z.string().min(1),
  /** The stable identity of this host's approval scope. Legacy hosts may omit it. */
  hostId: z.string().min(1).optional(),
  accessPolicy: z.enum(["network_reach", "pairing"]),
  protocols: z.array(
    z.object({ version: z.number().int().positive(), capabilities: z.array(z.string()) }),
  ),
});
export const remoteClientHelloSchema = z
  .object({
    appVersion: z.string().min(1),
    supportedProtocolVersions: z.array(z.number().int().positive()).min(1).max(32),
    requiredCapabilities: z.array(z.string().min(1)).max(64),
    optionalCapabilities: z.array(z.string().min(1)).max(64),
  })
  .strict();
export const remoteConnectionRequestSchema = remoteClientHelloSchema.extend({
  clientKind: remoteClientKindSchema,
  pairingCode: z.string().max(128).optional(),
});
export const remoteFailureSchema = z.object({
  code: z.enum([
    "invalid_endpoint",
    "unavailable",
    "remote_disabled",
    "protocol_mismatch",
    "capability_missing",
    "function_unavailable",
    "connection_expired",
    "invalid_protocol",
    "transport_failure",
    "synchronization_failed",
    "outcome_unknown",
    "consumer_overflow",
    "port_in_use",
    "authorization_required",
    "authorization_rejected",
    "pairing_refused",
    "authorization_storage_failed",
  ]),
  message: z.string(),
  nextAction: z.string(),
  transportCause: z.enum(["network", "proxy", "tls", "timeout", "local_network"]).optional(),
  host: remoteHostDescriptorSchema.optional(),
  client: remoteClientHelloSchema.optional(),
  missingCapabilities: z.array(z.object({ name: z.string(), reason: z.string() })).optional(),
  updateSide: z.enum(["client", "host", "both"]).optional(),
});
/** A remote failure with only its code, its reason, and its next action. */
export const remoteFailure = (
  code: RemoteFailure["code"],
  message: string,
  nextAction: string,
): RemoteFailure => ({ code, message, nextAction });
/** The reason and the next action of a remote failure, as one sentence pair. */
export const remoteFailureText = (failure: Pick<RemoteFailure, "message" | "nextAction">): string =>
  `${failure.message} ${failure.nextAction}`;
const REMOTE_PAIRING_FAILURES: ReadonlySet<RemoteFailure["code"] | undefined> = new Set<
  RemoteFailure["code"] | undefined
>(["authorization_required", "authorization_rejected", "pairing_refused"]);
/** True for a failure that a new pairing code can solve. */
export const isRemotePairingFailure = (code: RemoteFailure["code"] | undefined): boolean =>
  REMOTE_PAIRING_FAILURES.has(code);

export const remoteNegotiationResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("accepted"),
    host: remoteHostDescriptorSchema,
    connectionId: z.string().uuid(),
    connectionToken: remoteConnectionTokenSchema,
    authorization: remoteAuthorizationSchema.optional(),
    protocolVersion: z.number().int().positive(),
    missingOptionalCapabilities: z.array(z.string()),
  }),
  z.object({ status: z.literal("rejected"), failure: remoteFailureSchema }),
]);

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "localhost",
  "[::1]",
  "::1",
]);

export const isLoopbackHost = (host: string): boolean => {
  let hostname = host.replace(/\.$/u, "");
  // URL hostnames use compressed hex; programmatic bind hosts can use dotted IPv4.
  const mapped = /^(?:\[::ffff:([^\]]+)\]|::ffff:(.+))$/iu.exec(hostname);
  if (mapped) {
    hostname = mapped[1] ?? mapped[2] ?? "";
    if (!/^127(\.\d{1,3}){3}$/u.test(hostname)) {
      return /^7f[0-9a-f]{2}:[0-9a-f]{1,4}$/iu.test(hostname);
    }
  }
  return (
    LOOPBACK_HOSTS.has(hostname) ||
    hostname.endsWith(".localhost") ||
    (/^127(\.\d{1,3}){3}$/u.test(hostname) &&
      hostname.split(".").every((octet) => Number(octet) <= 255))
  );
};

const endpointSchema = (allowLoopback: boolean) =>
  z
    .string()
    .min(1)
    .superRefine((value, context) => {
      try {
        const url = new URL(value);
        const host = url.hostname.replace(/\.$/, "");
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          url.port === "0" ||
          (!allowLoopback &&
            (host === "localhost" ||
              host.endsWith(".localhost") ||
              host.startsWith("127.") ||
              host === "[::1]" ||
              host.startsWith("[::ffff:7f"))) ||
          ["0.0.0.0", "[::]", "[::ffff:0:0]"].includes(host) ||
          url.pathname.includes("//")
        ) {
          context.addIssue({
            code: "custom",
            message: allowLoopback
              ? "Enter an HTTP or HTTPS address without credentials, a query, a fragment or a wildcard host."
              : "Enter an http or https host address that other devices can reach. Do not include a password, query, fragment, wildcard, or loopback address.",
          });
        }
      } catch {
        context.addIssue({
          code: "custom",
          message: "Enter a full host address, such as https://your-computer.example.",
        });
      }
    });
export const remoteEndpointSchema = endpointSchema(false);
export const serverEndpointSchema = endpointSchema(true);
/** A host for a URL. An IPv6 address gets its brackets. */
export const formatHost = (host: string): string =>
  host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;

const remoteAccessFieldsSchema = z
  .object({
    listenHost: z
      .string()
      .min(1)
      .refine((value) => {
        try {
          const url = new URL(`http://${formatHost(value)}`);
          return url.href === `http://${url.hostname}/`;
        } catch {
          return false;
        }
      }, "Enter a listening hostname or IP address without a scheme, port, or path."),
    // Zero asks the operating system to choose a free port.
    listenPort: z.number().int().min(0).max(65535),
    publicEndpoint: remoteEndpointSchema.optional(),
    webOrigins: z
      .array(
        z.string().refine((value) => {
          try {
            const url = new URL(value);
            return ["http:", "https:"].includes(url.protocol) && url.origin === value;
          } catch {
            return false;
          }
        }, "Enter a web app origin such as https://app.example, without a path or trailing slash."),
      )
      .max(32)
      .optional(),
  })
  .strict();
const accessInput = (endpoint: typeof remoteEndpointSchema) =>
  remoteAccessFieldsSchema
    .extend({ publicEndpoint: endpoint.optional() })
    .superRefine((input, context) => {
      if (input.publicEndpoint !== undefined) {
        if (input.listenPort === 0)
          context.addIssue({
            code: "custom",
            path: ["listenPort"],
            message: "Use a fixed port with a public host address.",
          });
        return;
      }
      if (!endpoint.safeParse(`http://${formatHost(input.listenHost)}`).success) {
        context.addIssue({
          code: "custom",
          path: ["listenHost"],
          message:
            "Choose a network address that other devices can reach, or enter a public host address in Advanced.",
        });
      }
    });
export const remoteAccessEnableInputSchema = accessInput(remoteEndpointSchema);
export const serverAccessEnableInputSchema = accessInput(serverEndpointSchema);
/**
 * The remote control settings in the settings file. `configuration` is the listener of the last
 * enable with the port that it bound, so a restart and the next enable keep the same address.
 */
export const remoteAccessSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  configuration: remoteAccessEnableInputSchema
    .refine((configuration) => configuration.listenPort > 0, {
      path: ["listenPort"],
      message: "A saved remote control listener has a fixed port.",
    })
    .nullable(),
});
export const DEFAULT_REMOTE_ACCESS_SETTINGS = { enabled: false, configuration: null } as const;
export const remoteAccessConfigurationSchema = remoteAccessFieldsSchema.extend({
  publicEndpoint: serverEndpointSchema,
});
export const remoteAccessNetworksSchema = z.array(
  z.object({ name: z.string(), address: z.string().min(1) }),
);
export const remoteAccessStateSchema = z.object({
  status: z.enum(["disabled", "starting", "available", "failed"]),
  configuration: remoteAccessConfigurationSchema.nullable(),
  pairing: z.object({ code: remotePairingCodeSchema, expiresAt: z.iso.datetime() }).nullable(),
  /** Why the last pairing window closed, while no window is open. */
  pairingEnd: z.enum(["paired", "expired", "refused", "stopped"]).optional(),
  clients: z
    .array(
      z.object({
        clientId: z.string().uuid(),
        kind: remoteClientKindSchema,
        reference: z.string(),
        status: z.enum(["connected", "offline"]),
      }),
    )
    .nullable(),
  connectedClients: z.number().int().nonnegative().nullable(),
  failure: remoteFailureSchema.optional(),
});
export type RemoteHostDescriptor = z.infer<typeof remoteHostDescriptorSchema>;
export type RemoteAuthorization = z.infer<typeof remoteAuthorizationSchema>;
export type RemoteClientKind = z.infer<typeof remoteClientKindSchema>;
export type RemoteConnectionRequest = z.infer<typeof remoteConnectionRequestSchema>;
export type RemoteApprovedClient = NonNullable<
  z.infer<typeof remoteAccessStateSchema>["clients"]
>[number];
export const remotePairingQrSchema = z
  .object({
    type: z.literal("openducktor-pairing"),
    version: z.literal(1),
    endpoint: remoteEndpointSchema,
    code: remotePairingCodeSchema,
  })
  .strict();
export type RemotePairingQr = z.infer<typeof remotePairingQrSchema>;
export type RemoteClientHello = z.infer<typeof remoteClientHelloSchema>;
export type RemoteFailure = z.infer<typeof remoteFailureSchema>;
export type RemoteNegotiationResult = z.infer<typeof remoteNegotiationResultSchema>;
export type RemoteAccessEnableInput = z.infer<typeof remoteAccessEnableInputSchema>;
export type RemoteAccessConfiguration = z.infer<typeof remoteAccessConfigurationSchema>;
export type RemoteAccessNetwork = z.infer<typeof remoteAccessNetworksSchema>[number];
export type RemoteAccessState = z.infer<typeof remoteAccessStateSchema>;
/** A failed remote control: no pairing window, and devices that the host cannot report. */
export const failedRemoteAccessState = (
  failure: RemoteFailure,
  configuration: RemoteAccessConfiguration | null = null,
): RemoteAccessState => ({
  status: "failed",
  configuration,
  pairing: null,
  clients: null,
  connectedClients: null,
  failure,
});
export type RemotePairingEnd = NonNullable<RemoteAccessState["pairingEnd"]>;
export type RemoteAccessSettings = z.infer<typeof remoteAccessSettingsSchema>;
export const remotePairingStartInputSchema = z.strictObject({ renew: z.boolean().optional() });
export type RemotePairingStartInput = z.infer<typeof remotePairingStartInputSchema>;
export interface RemoteAccessBridge {
  readState(): Promise<RemoteAccessState>;
  readNetworks(): Promise<RemoteAccessNetwork[]>;
  enable(input: RemoteAccessEnableInput): Promise<RemoteAccessState>;
  disable(): Promise<RemoteAccessState>;
  revokeClient(clientId: string): Promise<RemoteAccessState>;
  /**
   * Opens a five-minute pairing window with a new single-use code. `renew` asks for the next code
   * of an expired window: the count of wrong codes then stays.
   */
  startPairing(options?: RemotePairingStartInput): Promise<RemoteAccessState>;
  /** Closes the open pairing window. */
  stopPairing(): Promise<RemoteAccessState>;
  subscribeState(listener: (state: RemoteAccessState) => void): Promise<() => void>;
}

const taskSource = z.object({ repositorySource: z.unknown() });

/** The capability required by each command or field introduced with remote runners. */
export const runnerCommandCapability = (
  command: string,
  args: Readonly<HostCommandInputRecord>,
): string | undefined => {
  switch (command) {
    case "local_image_read":
      return args.screenshot === undefined ? REMOTE_STREAMS_CAPABILITY : RUNNER_TRANSFER_CAPABILITY;
    case "runner_transfer_review":
    case "runner_transfer_start":
    case "runner_transfer_control":
    case "runner_transfers_read":
      return RUNNER_TRANSFER_CAPABILITY;
    case "git_get_file_patch":
      return GIT_FILE_PATCH_CAPABILITY;
    case "browser_tab_open":
      return args.page === "host" ? REMOTE_BROWSER_CAPABILITY : undefined;
    case "branch_auto_update_run":
    case "branch_auto_update_status_get":
      return REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY;
    case "workspace_provider_setup_commit":
      return args.branchAutoUpdate === undefined ? undefined : REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY;
    case "model_settings_read":
    case "model_settings_update":
      return REMOTE_MODEL_SETTINGS_CAPABILITY;
    case "get_theme":
      return REMOTE_THEME_READ_CAPABILITY;
    case "azure_organization_connection_discard":
    case "azure_organization_connection_get":
    case "azure_organization_connection_open":
    case "git_cancel_clone":
    case "workspace_clone_repositories_list":
      return REMOTE_CLONE_REPOSITORIES_CAPABILITY;
    case "gitlab_accounts_list":
      return args.instanceUrl === undefined ? REMOTE_CLONE_REPOSITORIES_CAPABILITY : undefined;
    case "runner_forget":
    case "runner_forget_preview":
    case "runner_rename":
    case "runner_revoke":
    case "runner_token_list":
    case "runner_token_create":
    case "runner_token_revoke":
    case "workspace_session_worktrees_list":
    case "workspace_session_external_list":
    case "workspace_session_external_release":
    case "workspace_session_import":
    case "agent_session_workflow_launch":
    case "workspace_session_launch":
      return REMOTE_RUNNERS_CAPABILITY;
    case "workspace_provider_setup_begin":
      return args.azureConnectionId === undefined
        ? REMOTE_CHECKOUTS_CAPABILITY
        : REMOTE_CLONE_REPOSITORIES_CAPABILITY;
    case "workspace_checkout_attach":
    case "workspace_get_shared_repo_settings":
    case "workspace_save_shared_repo_settings":
    case "workspace_set_shared_repo_settings_trust":
      return REMOTE_CHECKOUTS_CAPABILITY;
    case "task_create":
      return taskSource.safeParse(args.input).data?.repositorySource !== undefined
        ? REMOTE_WORKFLOW_SOURCE_CAPABILITY
        : undefined;
    case "workspace_workflow_get":
      return args.targetRunnerId !== undefined ? REMOTE_WORKFLOW_SOURCE_CAPABILITY : undefined;
    case "workflow_repository_remove":
    case "workflow_repository_save":
      return REMOTE_WORKFLOW_SOURCE_CAPABILITY;
    case "workspace_process_stop":
    case "workspace_processes_list":
      return REMOTE_PROCESSES_CAPABILITY;
    case "workspace_stage_local_attachment":
      return args.browserUpload ? REMOTE_BROWSER_CAPABILITY : REMOTE_STREAMS_CAPABILITY;
    case "session_html_preview_read":
      return REMOTE_STREAMS_CAPABILITY;
    case "usage_report_read":
      return args.targetRunnerId === undefined && args.readyRunners === undefined
        ? REMOTE_AGGREGATE_USAGE_CAPABILITY
        : REMOTE_USAGE_RUNNERS_CAPABILITY;
    case "usage_sources_list":
      return USAGE_SOURCES_CAPABILITY;
    case "runner_resources_read":
      return RUNNER_RESOURCES_CAPABILITY;
    case "workspace_update_agent_model_favorites":
      return REMOTE_RUNNER_FAVORITES_CAPABILITY;
    case "task_worktree_restore":
    case "task_worktree_recovery_required":
    case "task_worktree_restore_options":
      return TASK_WORKTREE_RESTORE_CAPABILITY;
    case "side_chat_start":
      return args.sideChatId !== undefined ? REMOTE_SIDE_CHAT_START_ID_CAPABILITY : undefined;
    default:
      return args.targetRunnerId !== undefined ? REMOTE_RUNNERS_CAPABILITY : undefined;
  }
};
