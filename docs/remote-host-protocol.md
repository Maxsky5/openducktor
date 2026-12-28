# Remote host protocol

## Clients and hosts

A host runs workspaces, agents, sessions, and terminals. A client shows the work of its selected host.

Electron and the normal web runner select their own local host by default. The standalone web client starts at a host picker and does not start a host.

Select the host icon at the bottom of the workspace rail, left of Settings, to open Host connection. The connection form shows the current host and a Host address field. Desktop app host and Web runner host name the host supplied by that shell. Enter the address and the pairing code that the other host shows after Add device. Typing the sixth digit connects; a change to one digit of a full code waits for Connect. Select a digit to replace it. The client first connects once to check the host, pairs and saves the access when a code is given, and releases that connection. A failure stays in the form with its reason and next action. A success shows Connected for one second, then the page opens the host with the saved access. A paired client leaves the code empty. Use desktop host or Use web runner appears only when that shell has a local host and it is not selected. Host changes sit in the dialog footer, with Cancel on the left. Disconnect returns a remote client to the connection screen. Cancel keeps the current host. During onboarding, the host icon sits with the header controls.

For a selected local host, the Remote control and Connect to a host tabs separate sharing from host selection. Remote control opens first, because the host icon shows its status. While sharing is off, the tab shows the network list with the saved or only network chosen, and Turn on remote control starts sharing on that network. While sharing is on, the tab shows the sharing switch, the live client count, Add device, and the paired devices. Network settings opens Remote control in Settings. These controls use the same host state and operations as Settings.

Connecting to the current host again reloads the window, for example after a new pairing. Switching to a different host or disconnecting also reloads the window and clears the old host's reads, events, and work state. The client stops local delivery at once and waits for pending admission cleanup before it reloads. Cleanup uses the existing setup deadline. A lease release waits for the host answer or for the loss of the channel. Host work keeps running. Remote drafts stay in the memory of their client connection and are lost on reload or host change. Copy any unsent draft first. Existing local drafts stay on this device.

The standalone client starts at the connection page on its first visit. Use `bun run browser:client` to test this mode. It reads no host settings or work until the connection is ready. The connection page has Light, Dark, and System theme choices and saves its theme in this browser.

The client saves its host choice in this browser's local storage and restores it after reload or a later visit. The address bar contains no selected host. Disconnect saves the connection page as the next startup choice. Remote work routes use the URL hash. Host selection adds no task-store record or schema.

Remote control, app updates, external links, and clipboard functions belong to the local shell even when its client views another host. A standalone client has no local host and does not show Remote control.

See [the web runner guide](web-runner.md#deploy-your-own-copy) for the static client build.

## Access and host ownership

Remote access is an extra entry point to the running Electron or web host.
Both shells use `@openducktor/remote-host` and the same command router, event journal, host channel, task and notification streams, terminal service, and resource readers as their local frontend.
Each Electron window opens the host channel of its own host on a loopback listener. Preload IPC keeps only shell functions, such as terminals, browser tabs, updates, and notifications.
Closing the Electron window still stops its host and all remote connections.

Remote access is disabled by default. No pairing code exists until the local operator selects Add device. Add device opens a pairing window with one six-digit code that approves one new client. The window closes when a client pairs, after five minutes, after five wrong codes, when the operator selects Stop pairing, or when Remote control stops. The operator state reports why the last window closed in `pairingEnd`: `paired`, `expired`, `refused` after five wrong codes, or `stopped`. While the operator keeps the pairing view open, an expired code gets a new one at once, and the old code stays dimmed until the new one arrives. A pairing shows Device paired, and five wrong codes show why pairing stopped. A closed window refuses every code, so code guessing never outlasts one operator request. The view asks for the next code with `startPairing({ renew: true })`. A renewal of an open or expired window keeps the count of wrong codes, so a view that stays open gives no fresh guesses. Add device sends no `renew` and starts a new count. Approval needs no separate host click. The pairing view shows two numbered steps: the host address with Copy, then the code. The QR code tab shows the same address and code for the mobile app, and the QR code is created only when the operator opens that tab. Copy address copies no secret. Pairing QR codes contain the address and current code, never a saved credential.

Sharing a code grants control of the host's workspaces, agents, and terminals. A paired client can also read and download files and edit text files outside these workspaces with the permissions of the runner. Unprotected HTTP can expose pairing codes, access credentials, and host data. Anyone who intercepts the codes or credentials can use this host. Use HTTPS or a protected network.

The host and client save each approval. Browser and desktop clients use a separate versioned localStorage entry per canonical endpoint. Mobile uses Expo SecureStore per saved host. Reload, restart, network loss, and mobile suspension reuse saved access. Disconnecting or switching hosts keeps approval. Removing a mobile host deletes its device data and credential. Revoked or damaged access requests a new code without dropping the entered address. On browser and desktop clients, the Pair with host page uses the same code field, alert, and Connected view as the connect screen: it pairs, shows Connected for one second, and then the connection reconnects with the new saved access.

Only local operator controls show codes and approved clients. Remote control settings lists connected and offline approvals. Each entry has the reported app kind, such as Mobile app or Web browser, and a unique short reference. The app kind does not verify a physical device. Remove deletes the approval before closing every admission on this host and ending its delivery. Other clients and accepted host work continue. Disablement discards codes and live admissions but retains remembered approvals.

Approvals use one stable scope per shell, development instance when present, and host profile. `OPENDUCKTOR_HOST_PROFILE` defaults to `default` and accepts `[a-z0-9][a-z0-9_-]{0,63}`. Hosts of the same shell and profile share one identity and one approval list. Every admission reads its approval from disk, so a removal applies to both hosts at their next negotiation. The other host keeps the device's current connection until then. Use different profiles to keep the approvals of concurrent hosts separate.

The host stores its UUID in `<config-root>/remote-access/hosts/<scope-key>/identity.json` and one immutable approval in `clients/<clientId>.json`. The approval list ignores other files in `clients`, such as `.DS_Store`. The scope key encodes the shell, development instance, and profile tuple. Approval files store the client UUID, reported app kind, and SHA-256 token hash. They contain no reusable secret. Missing or corrupt identity in a populated scope is a storage failure. General settings writes cannot restore a deleted approval.

The shell owns the host, and the network adapter owns its listener and connections.

```mermaid
flowchart TD
    E["Electron window"] --> D["Desktop channel listener"]
    D --> H["Existing host services"]
    L["Private browser frontend"] --> H
    R["Remote native or browser client"] --> N["Shared network adapter"]
    N --> H
    O["Local operator controls"] --> N
```

## Enable and disable

Open Settings, Remote control in the local frontend.
This page lets other devices access the current OpenDucktor instance.
Choose the network that the other device can reach, then turn on Enable Remote Control. Host connection can also turn it on.
The host lists its own network addresses and uses IPv4 when that network has it, or unscoped IPv6 otherwise.
Loopback and scoped link-local addresses do not appear in this list.
The listener uses port `14328` unless the operator enters another port in Advanced.
The default address is the listener origin, such as `http://192.168.1.9:14328`. Users do not add a `/remote` suffix.
Select Add device, copy the address into a compatible OpenDucktor client, and enter the pairing code. The mobile app can scan the QR code instead.
A browser opened at the host address shows its descriptor as JSON. To use the full app, open a standalone web client and paste the host address into its picker.
The On status means the listener started; it does not prove that a phone can reach it.
The local host uses a laptop icon. It uses the running-session color when remote control is on and gains a small dot when external clients connect. The tooltip gives the client count. Each approval with an open host channel or terminal socket counts once, including when several tabs share it. Closing its last socket clears it from the count. Operator status updates use the existing live status subscription.
Advanced contains the port, the local listen address, and the public host address.
When another app uses the port, the page shows `port_in_use` and a "Use another port" action.
That action asks the operating system for a free port, and the host keeps that port from then on.
The local listen address selects which network accepts connections; a wildcard or loopback listen address needs an explicit reachable public host address.
The public host address sets the copied address, QR code, allowed hostname and browser origin, and optional path prefix. It does not configure a proxy.
Invalid fields show a readable error before the listener starts.
An invalid endpoint or a bind failure leaves local host work usable and shows a configuration failure.
Turn off Enable Remote Control to stop admission and end every remote attachment.
Disablement also closes pending remote HTTP responses and active transfers on a shared listener.
Accepted commands continue under the host's command lifetime.
Terminal client cleanup detaches observers; it does not close a shared PTY.

Each shell accepts this startup configuration:

```sh
OPENDUCKTOR_REMOTE_HOST=100.64.0.1
OPENDUCKTOR_REMOTE_PORT=14328
OPENDUCKTOR_REMOTE_ENDPOINT=http://100.64.0.1:14328
```

Supply all three values to request enablement.
A partial or invalid configuration shows a remote failure.
Enable and disable take effect immediately.
The host saves the operator's choices in `remoteAccess` of the settings file: the on or off state and the listener of the last enable, with the port that it bound.
A disable keeps that listener, so the next enable uses the same address.
At start, the host turns remote control on again with the saved listener when it was on.
A saved port that another app took shows `port_in_use`. The host does not choose another port by itself, because the clients know the old address.
Startup configuration from environment variables or launcher options replaces the saved listener for that run and is not saved.
No connection IDs or device records enter durable storage.
In the local operator contract, `listenPort: 0` requests a free port from the operating system.
The returned `configuration` names the bound port, and `configuration.publicEndpoint` always contains the resolved connection address.
While remote control is off or failed, `configuration` is the saved listener, which the next enable uses.
The private network-list route is `GET /remote-access/networks`; remote clients cannot use it.

The endpoint must use `http` or `https`, include the work mount path, and contain no credentials, query, fragment, wildcard, loopback hostname, or zero port.
Direct HTTP access needs the mobile platform's cleartext-network permission.
The native app owns that platform setup.
HTTPS clients must validate certificates; they must not downgrade to HTTP or ignore certificate failures.

## Web entry points and proxies

The normal launcher needs no network parameters to open Remote control or Host connection. Enabling Remote control starts a separate work listener while the local frontend stays private. It does not publish the browser UI.

The work listener accepts `https://app.openducktor.dev`, loopback web client origins, packaged Electron's origins (`null` on HTTP requests and `file://` on WebSocket handshakes), and its own public origin. Add another static web deployment's origin in Advanced, Other web clients. An origin contains the scheme, hostname, and optional port, with no path or trailing slash. This allowlist applies to HTTP requests and to the host channel and terminal WebSockets. Unlisted browser origins get a `403` response. Allowed preflight responses send `access-control-max-age: 600`, so a browser reuses one preflight for up to 10 minutes.

An HTTPS web client must use an HTTPS host endpoint. A native client can use HTTP if its platform permits it. Hosting the client and exposing the host are separate operations.

A non-loopback web `--host` or `--external-url` enables remote browser mode.
Network browser pages and their work endpoints require HTTPS.
The launcher rejects an HTTP browser origin or explicit work endpoint before it starts services.
The launcher prints a separate loopback Local operator URL and serves local configuration there.
The network browser configuration contains the remote work endpoint and no launcher or local app token.
Remote browsers cannot enable, disable, update, install, or stop the shell.
Loopback-only HTTPS and proxy configurations keep local browser mode.

Existing `--host`, `--external-url`, `--backend-port`, and `--base-path` options still define the network URLs.
The remote endpoint uses the browser backend URL without an added path suffix.
Use `--remote-endpoint` for a different complete proxy work endpoint.
Explicit `--host`, `--backend-port`, and `--remote-endpoint` values override `OPENDUCKTOR_REMOTE_HOST`, `OPENDUCKTOR_REMOTE_PORT`, and `OPENDUCKTOR_REMOTE_ENDPOINT` in both browser modes.
These overrides do not enable remote access in an otherwise local run without remote startup values.
When the remote and private bind addresses and ports match, their separate request handlers share the existing private HTTP listener.
Private app-session requests keep their existing protection and URLs.
Remote discovery and negotiation routes, authorization fields, connection tags, and their preflights select the remote handler, including when private credentials are present.
Without remote admission, local app or control credentials select the protected private handler; other requests select the remote handler with the configured prefix or its stripped proxy mapping.
Disabling remote access removes remote admissions and attachments while the private listener remains available.
The launcher resolves an OS-assigned backend port before publishing the remote endpoint.

For this command, clients use `https://machine.ts.net/api`:

```sh
npx @openducktor/web --host 127.0.0.1 \
  --external-url https://machine.ts.net --base-path /api \
  --backend-port 14327
```

Forward `/api` and its child routes to the remote listener at `127.0.0.1:14327`.
The proxy can retain the complete configured endpoint prefix or strip it to `/`.
Forward the frontend origin to its frontend port.
Do not forward the private local backend or its `/remote-access` and launcher routes.
Forward the WebSocket upgrades of `/channel` and `/terminal` with their offered subprotocols, and allow streaming responses for files.
Do not redirect work requests; configure clients with the final endpoint.
Keep the configured browser origin and Host header in the allowlists.
Native HTTP requests can omit Origin; browser headers do not identify a device.

## Compatibility

The current remote protocol is `24`, as `REMOTE_PROTOCOL_VERSION` in `packages/contracts` sets.
A host and a client connect only when they use the same protocol version.
The protocol version is independent of app release versions.
A host and a client can use different app versions in the same protocol version.
Version 21 adds tolerant reads of host data. A client of an earlier version cannot connect to a version 21 host.
Version 22 removes `displayRules` from workflow steps. Clients work out the step display from review verdicts and the `blocked` state.
Version 23 names a workspace by `workspaceId` only and names each resource of a machine by its `runnerId`: sessions, terminals, worktrees, files, browser tabs, and HTML previews. Commands and events no longer carry `repoPath` as an identity. Each runner command sends a top-level `runnerId`, and `RUNNER_COMMAND_NAMES` in `packages/contracts` lists these commands. A machine command without a workspace, such as the platform, process, runtime, browser, usage, PATH, and Git reads, sends the `runnerId` of the embedded runner. Workspace records and repository settings carry the folder of a workspace in their `checkout` object. The `runners_list` read lists the runners of the host and marks the embedded runner. See [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md).
Version 24 removes `description` from MCP task summary tool outputs. Older clients parse those outputs with strict schemas and cannot render new task cards.

Read [remote protocol versioning](remote-protocol-versioning.md) for the change rules and the tolerant reads of host data.

| Baseline capability | Meaning |
|---|---|
| `host.work.v1` | Host reads and commands for workspaces, tasks, sessions, queues, runtime actions, history, and staging. |
| `host.channel.v1` | The host channel: commands, host events, notifications, task event streams, and heartbeats. |
| `agent.live.v1` | Live session snapshots, ordered changes, context, pending input, and replies. |
| `terminal.v3` | Shared terminal creation, observation, attachment, input, resize, acknowledgements, and output recovery. |
| `work.resources.v1` | Registered task assets and staged attachment previews. |

| Optional capability | Meaning |
|---|---|
| `agent.queue_dismiss.v1` | The host accepts the `dismiss` action in `agent_session_message_queue_manage` for messages with unknown delivery. The client offers Dismiss when the host supports it and asks for confirmation before sending the action. |
| `filesystem.media_stream.v1` | Read audio and video metadata and play a file through [media streams](#media-streams). |
| `filesystem.file_download.v1` | The host serves `filesystem_prepare_file_download` and sends the bytes of the file through [media streams](#media-streams). A client without it disables file downloads and tells the user to update the host. |
| `filesystem.external_streams.v1` | The host also supports media streams and downloads outside the working directory. Each action still needs its own capability. |
| `history.tool_details.v1` | The host reads `toolDetails: "on_demand"` in a session history read and serves `agent_runtime_load_session_tool_part`. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `history.compact_pages.v1` | The host serves `agent_runtime_load_session_history_page` for compact paged session history. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `history.subagents.v1` | The host reads `content: "subagents"` in a session history read. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `session.html_previews.v1` | The host stores published session HTML previews in a workspace folder and serves `session_html_preview_read`. |
| `session.subagents.v1` | The host serves `subagents_list`, `subagent_stop`, and `subagent_result_resend`. It can publish `subagent_link_changed`, `subagent_run_changed`, and optional `subagentRuns` in snapshots and parent history. A verified child prompt can include `delegatedRun` in its history. Clients can offer model mentions and send `requestInstanceId` for child question replies. |
| `runtime.model_selection.v1` | Clients can send `disabledModels` in runtime profile edits. The host returns enabled models in `models`. The optional fields `disabledEntries` and `unlistedDisabledModels` identify excluded models with and without a catalog entry. |
| `session.side_chats.v1` | With `session.mentions.v1`, the host serves `side_chat_start`, `side_chats_list` and `side_chat_discard_unused`. It publishes `side_chat_record_changed` on the session stream. Set `includeSideChats` on `session_directory_list` to search or resolve side chats. |
| `session.side_chat_titles.v1` | With `session.side_chats.v1`, the host serves `side_chat_update_title`. Send `workspaceId`, `id` and the action `rename` with a title or `regenerate` without one. The host publishes the new title in `side_chat_record_changed`. |
| `session.snooze.v1` | The host keeps session snoozes. It serves `session_snoozes_list` with `workspaceId`, `session_snooze_set` with `chat` and `wakeAt`, and `session_snooze_wake` with `chat`. A wake time must be after the host clock, and `null` snoozes until the session needs the user. The set and wake commands return no data. Each change publishes `session_snooze_changed` on the session stream with `chat` and `snooze`, which is `null` when the snooze ends. Only the wake time sets `timedWake: true`. The host reads `notifications.snoozeEnded` for the **Snooze ended** notification. A client without the capability hides Snooze. |
| `session.pull_requests.v1` | The host links pull requests to Workspace Sessions from their branch and sends `pullRequest` and `pullRequestMergeAction` on the session record. It serves `workspace_session_set_pull_request_merge_action` with `workspaceId`, `sessionId`, and `pullRequestMergeAction`, where `null` follows the global setting. It reads `git.sessionPullRequestMergeAction`, `notifications.sessionAutoArchived`, and `notifications.sessionAutoArchiveBlocked`. A client without the capability shows no session pull request choice and no setting rows. |
| `session.mentions.v1` | The host serves `session_directory_list` and runs the session tools. A `sessionIds` read returns `matches`, the entry of each requested ID, so a client reads all chips of a view in one request. A client without it shows no session rows in the `@` menu and keeps pasted session links as text. |
| `session.directory_context.v1` | With `session.mentions.v1`, the host accepts the optional `context` field on `session_directory_list` to rank `@` session autocomplete for the active task or chat family and exclude the current session. A client without it omits `context` and filters the current session locally. |
| `agent.assets.v1` | The host serves the agent asset commands: `agent_assets_list`, `agent_assets_mcp_connections`, `agent_asset_save`, `agent_asset_delete`, `agent_asset_set_enabled`, `agent_asset_mcp_sign_in`, and `agent_asset_mcp_sign_in_result`. A client without it hides the Agent assets page. |
| `browser.viewport.v1` | The host keeps a page size for each browser tab, reports it in `BrowserTabSummary.viewport`, and serves `browser_tab_set_viewport`. |
| `git.pull_request_search.v1` | The host serves `repo_pull_requests_search`, the read of the `#` pull request picker of the composer. A client without it shows the picker with a notice to update the host. |
| `workflows.designer.v1` | The host has the built-in `Workflow designer` role. It reads `expectedDraftUpdatedAtMs` and `expectedLatestVersion` in `workflow_draft_save`. |
| `runtime.profiles.v1` | The host supports named runtime profiles, optional `runtimeProfileId` fields on runtime and session commands, `runtimeProfiles` in settings and runtime status, and `usageSourceId` / `sources` / `bySource` on usage reports. Older clients without this capability use the default profile projection. |
| `model.favorite_profiles.v1` | The host accepts and stores optional `runtimeProfileId` fields on `workspace_update_agent_model_favorites` entries. A client without it reads only default-profile favorites and updates only default-profile favorites while the host keeps named-profile favorites intact. A newer client strips default profile IDs and refuses named profile favorites when connected to a host without this capability. |
| `repository.shared_files.v1` | The host reads and writes the shared files of a checkout: `workspace_get_shared_repo_settings`, `workspace_save_shared_repo_settings`, `workspace_set_shared_repo_settings_trust`, `workflow_repository_save`, `workflow_repository_versions`, and `workflow_repository_remove`. A client hides the repository controls on a host without it. |
| `session.mcp_servers.v1` | The host serves `session_mcp_options`, `agent_runtime_load_session_mcp_servers`, and `workspace_session_set_draft_mcp_servers`, accepts optional `mcpServerOverrides` on session launch and fork commands, accepts optional `workingDirectory` on `agent_assets_mcp_connections`, and publishes optional `mcpNotices` on live session snapshots. Clients require both `agent.assets.v1` and `session.mcp_servers.v1` to show per-session MCP controls. |
| `session.draft_tools.v1` | The host runs terminals and browser tabs for a new session draft. It accepts the optional `draft` field on `terminal_create`, `browser_tab_open`, and `browser_tab_start`, accepts the optional `sessionId` and `firstMessageComments` on `workspace_session_launch` and saves the session under `sessionId`, and serves `workspace_session_draft_busy_terminals`, `workspace_session_draft_release`, and `workspace_session_first_message_comments`. A client without it shows no panels on the draft page and sends none of these fields. |
| `session.composer_predictions.v1` | The host accepts the `chat.composerPredictions` setting and publishes the optional `composerPrediction` field on live session snapshots. A client without it hides the setting. A client that reads no prediction shows its normal placeholder. |

Discovery returns `shell`, `appVersion`, `hostInstanceId`, `hostId`, `accessPolicy: "pairing"`, and supported protocol versions with capability names.
`hostInstanceId` identifies the live host run; it is not a durable trust identity.
`hostId` identifies the host approval scope across restarts. It grants no access. Legacy descriptors can be read only to report which peer needs an update. A remote connection requires protocol 20, pairing support, and a stable scoped host ID before the client sends proof.
`POST /connections` accepts at most 65,536 body bytes, including JSON whitespace. This allows the application hello fields and capability lists with room for future capability names.

The host checks `Content-Length` before reading and counts streamed bytes even when that header is absent or false. An oversized body returns HTTP 400 with the typed `invalid_protocol` refusal, the byte limit, and an action to send a smaller hello without extra fields or padding.

The host cancels the body before parsing or admission and closes the HTTP connection after it sends the refusal. Host and Origin checks run before body reads.

Negotiation sends this client hello:

```json
{
  "appVersion": "mobile-release",
  "supportedProtocolVersions": [24],
  "clientKind": "mobile",
  "pairingCode": "123456",
  "requiredCapabilities": ["host.work.v1", "host.channel.v1", "agent.live.v1", "terminal.v3", "work.resources.v1"],
  "optionalCapabilities": ["agent.queue_dismiss.v1", "history.tool_details.v1", "history.compact_pages.v1", "session.html_previews.v1", "agent.assets.v1", "git.pull_request_search.v1", "runtime.profiles.v1", "repository.shared_files.v1", "session.mcp_servers.v1", "session.directory_context.v1", "session.mentions.v1", "session.side_chats.v1", "session.side_chat_titles.v1", "session.snooze.v1", "session.pull_requests.v1", "session.composer_predictions.v1"]
}
```

Acceptance returns the descriptor, selected protocol, transient `connectionId`, separate live `connectionToken`, and missing optional capabilities. Code approval also returns a host-specific saved grant with `hostId`, `clientId`, and `token`. The client saves it before it opens the host channel. Saved credentials serve negotiation only, through `Authorization: Bearer <saved-token>`, and never return in the response. Submit a code or a saved credential, never both. Neither proof requests code entry. A code without an open pairing window returns `pairing_refused`. The fifth wrong code closes the window. Remembered access remains usable.
A protocol mismatch names both app versions and supported protocols and states which side needs an update.
A missing required capability refuses admission and names that capability.
Missing optional capabilities leave admission usable; their unsupported functions report `function_unavailable`.
Runtime readiness remains a separate host failure.
Clients use host commands for runtime work; a host runtime's loopback route is never their network target.

## Work routes

Let `R` be the complete work endpoint.
Every resource read, host channel, and terminal upgrade must resolve a current negotiated connection.
Except for the native player requests under [media streams](#media-streams), HTTP clients send `x-openducktor-connection-id` and `Authorization: Bearer <connectionToken>`.
Negotiation does not set a cookie, and cookies cannot select a remote connection.
Connection IDs remain in memory and expire after 60 seconds without requests or open sockets.
The host bounds admissions to 128 and task leases to 32 per connection.
The ID alone grants no access. Each live token belongs to its admission and remembered approval. A revoked saved credential remains invalid after restart. Codes and credentials never belong in request URLs, logs, or diagnostics.

| Method and route | Contract |
|---|---|
| `GET R` | Discover the host. |
| `POST R/connections` | Check compatibility and one authorization proof. |
| `DELETE R/connections/current` | Release this live admission. |
| `GET R/channel` | Upgrade to the [host channel](#host-channel). |
| `GET R/terminal` | Upgrade to terminal protocol 3. |
| `GET R/task-assets/{workspaceId}/{taskId}/{scope}/{assetId}` | Read a registered task asset. |
| `GET R/media-preview/{streamId}` and `HEAD R/media-preview/{streamId}` | Read one authorized audio or video file or a byte range of it. |
| `GET R/local-attachment-preview?path={stagedPath}` | Resolve and read a staged attachment. |

Startup progress uses `openducktor://session-startup-progress` on the host event name `startup`. Each event carries a cumulative operation snapshot. Its replay gap is separate from task, browser, and runtime events. Clients establish the event subscription before they send a tracked startup command.

Remote protocol `3` also carries initial terminal command outcomes in terminal summaries. Terminal frames use protocol `3`. A host and client must both support `terminal.v3`; admission refuses a mismatched version with update guidance.

Command validation, workflow transitions, approvals, selected-runtime resolution, session ownership, and resource limits stay in host services.
A lease ID alone cannot access another connection's task stream.
Resource responses retain the host's access restrictions and private no-store headers.
Shell functions `open_external_url`, `system_open_directory_in_tool`, and `system_open_file` are unavailable remotely.
Remote `system_list_open_in_tools` calls return an empty list so clients do not offer host applications that they cannot launch.
Launcher shutdown, installation, and updater controls have no remote routes.

Socket upgrades offer the route protocol, `openducktor-connection.<connectionId>`, and `openducktor-authorization.<connectionToken>`. The route protocol is `openducktor-channel.v1` for `R/channel` and `openducktor-terminal.v3` for `R/terminal`. The server verifies both tags and selects only the route protocol. HTTP connection and authorization fields, when present, must agree with the tags. Browser and native WebSockets use the live token in the tags. Saved credentials never enter subprotocols or URLs.
Native upgrades can omit Origin or use the configured public endpoint origin.
Use the same runner ID, terminal ID, and last consumed sequence to attach to a surviving PTY.
Keep terminal protocol backpressure, replay, screen restore, overflow, and lost-handle meanings unchanged.
Terminal IDs are local to a runner. Each terminal frame that names a terminal also names its `runnerId`, and the host refuses a frame of a runner that it does not run with a `protocol_error`.

Terminal list observers use `observe_list` with a transient `subscriptionId`, the `runnerId` of the terminals, and an existing `TerminalListFilter`. The host sends `list_snapshot_start`, one `list_updated` per summary, and `list_snapshot_end`, then sends summary updates and `list_removed` until `unobserve_list` or connection close. A `list_updated` frame carries validated summary JSON in its binary body, because retained Action output can exceed the header limit. A connection can hold at most 32 list subscriptions. List observation attaches to no output and inspects no process. Reconnect sends a replacement snapshot before list recovery completes.

Each host instance assigns a monotonic revision to terminal metadata changes. List responses, snapshot starts, updates, and removals carry that revision. Successful create, Action start, and close replies include the complete list for the terminal's canonical scope. Clients apply the newest revision to their scoped query cache. They discard older HTTP replies and buffered snapshots. A partial summary never advances the list past an earlier unrelated update unless a complete snapshot already includes that update.

| HTTP status | Meaning |
|---|---|
| `400` | Malformed protocol or request. |
| `401` | Pairing or authorization is required or refused. |
| `409` | Missing capability, expired admission, or unavailable function. |
| `426` | No shared protocol version. |
| `503` | Disabled admission, unavailable host, or authorization storage failure. |

A structured `RemoteFailure` contains `code`, `message`, and `nextAction`, with compatibility metadata when needed.
Host command failures preserve `HostInvokeFailure`, including accepted and partial outcomes.
A host error can carry `details` with a `reason`, such as `WORKFLOW_DRAFT_STALE_REASON`, that a client acts on.
If an Electron command fails and its error log also fails, the remote response reports the logging failure and keeps the command outcome data.
An unreachable endpoint cannot explain whether the host stopped, remote access was disabled, or the network failed.
Report only the evidence the platform supplies.

## Host channel

Each client opens one host channel WebSocket. Remote clients open `R/channel` after admission. The local web runner opens `/channel` with its session cookie. An Electron window opens the `/channel` route of a loopback listener in the Electron main process. That listener also serves [media streams](#media-streams). The socket checks the renderer origin and the `Host` header, and needs a per-launch token in the `openducktor-authorization.<token>` subprotocol tag. Only OpenDucktor windows get the token, over preload IPC. A packaged window sends the socket origin `file://`; a development window sends the origin of its development server. Browsers allow only six HTTP/1.1 connections per site, and WebSockets do not count against that limit. So one client never blocks the requests of another client of the same host. `packages/contracts/src/host-channel-schemas.ts` defines every message.

The channel uses binary frames of UTF-8 text. Each frame starts with one JSON header. An optional JSON body follows the first line feed. A client reads a body only when it needs it.

The client sends requests and cancels. Each request has a numeric `id`, and the host answers it with a `result` frame, whose body is the result, or an `error` frame.

A result body larger than 256 KiB, `HOST_CHANNEL_RESULT_PART_BYTES`, comes in `result_part` frames, and the `result` frame has the last part. Each part body has the next bytes of the result JSON, so a part can stop inside a UTF-8 character. The client joins the bytes of all parts before it reads the JSON. The host sends the next part only after the socket sends all buffered data. So on a slow link, heartbeats, events, and other replies pass between the parts of a large result, and the client keeps getting frames. After a cancel, the host sends no more parts of that result.

| Request method | Use |
|---|---|
| `events.open` | Send the host event cursor and the notification cursor. The host replays the retained events, answers with `hostEpoch`, `hostEventId`, `hostChanged`, and `gaps`, then sends live events and notification frames. A channel opens events once. |
| `invoke` | Run a host command with its `command` and `args`. |
| `task_events.subscribe` | Create an owned task lease. The result has `subscriptionId` and the captured `replayBoundary`. Frames of the lease follow the result. |
| `task_events.attach` | Deliver an existing owned lease on this socket. The host replays unacknowledged frames. |
| `task_events.ack` | Acknowledge a task cursor after applying state. |
| `task_events.release` | Release an owned lease. |
| `remote_access.observe` | Send the remote access state of the local operator. Remote clients get `function_unavailable`. |
| `remote_access.unobserve` | Stop the remote access state. |

The host also sends `host_event` frames with the event `id` and `name` in the header and the envelope as the body, `notification` frames, `task_frame` frames, `remote_access_state` frames, and a `heartbeat` frame every 15 seconds.

An `error` frame has one of these kinds:

| Kind | Meaning |
|---|---|
| `host` | The host ran the command, and it failed. It carries the `HostErrorResponse`, with `HostInvokeFailure` when known. |
| `refused` | The host ran no work. It carries a `RemoteFailure`, such as `function_unavailable`, `remote_disabled`, `consumer_overflow`, or `connection_expired` for a lost lease. |
| `reply_too_large` | The host ran the command, but its reply is larger than the channel limit. |

A network path, such as a NAT, a proxy, or the Android emulator, can drop an idle socket without closing it. The heartbeat keeps the path busy. A client treats a channel without frames for 45 seconds as a lost connection.

A client can also go away without a close, for example when a phone loses its network. TCP keeps such a socket open for many minutes, and the host would keep its admission, its task leases, and its connected status. So the host sends a WebSocket ping to each channel and terminal socket every 15 seconds. Browsers and React Native answer pings by themselves. When a socket gets no byte for three checks in a row, the host ends it. Bytes of a large message also count, so a slow upload does not end its socket.

The host compresses frames of 256 bytes or more when the client negotiated `permessage-deflate`. So the small event of each streamed token is compressed, and heartbeats and empty results are not. When the client negotiates `server_no_context_takeover`, the `ws` library compresses only frames of 1 KiB or more. Task frames wait while the socket buffers 1 MiB or more and resume when it drains. A client that lets 64 MiB of events queue up cannot keep up, so the host closes its channel with code 1013, and the client reconnects and replays.

A client can stop waiting for a request with an `AbortSignal`, for example at a diagnostics deadline. The client drops the request at once, holds no connection for it, and sends `{ "type": "cancel", "id": ... }`. The host interrupts a running command of `HOST_READ_COMMAND_NAMES`, which runs its cleanup, and sends no answer. A closed socket also interrupts its running reads. A command that can change host state keeps running after a cancel or a socket loss, because an interrupted change can leave partial state. The diagnostics checks `path_check`, `git_check`, and `task_store_check` refresh or prepare host state, so they also keep running.

## Runner protocol

The server and each runner talk through the runner protocol. The server is the part of the host that keeps tasks and shared data. A runner does the machine work, such as Git, terminals, and runtimes. The host process has one embedded runner, and it uses the runner protocol over an in-memory link. See [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md).

`packages/contracts/src/runner-protocol-schemas.ts` defines the messages. The `@openducktor/contracts/runner-link` subpath exports the messages, the runner operations, and the server requests. The root export of `@openducktor/contracts` does not include them, because the clients do not use them. `RUNNER_PROTOCOL_VERSION` sets the version of this build, and `SUPPORTED_RUNNER_PROTOCOL_VERSIONS` sets the range that this build can use.

The runner protocol uses the frames of the [host channel](#host-channel): one JSON header, then an optional body after the first line feed. Each end sends requests to the other end. Each request has a numeric `id`, and the other end answers with a `result` frame, `result_part` frames, or an `error` frame, as on the host channel. Each end can send a `cancel` frame. A cancel stops an operation that its schema marks `cancellable` and a relayed client command of `HOST_READ_COMMAND_NAMES`. Other work keeps running.

The first request of a runner is `runner.hello`. It has `runnerId`, `appVersion`, `supportedProtocolVersions` as a `{ min, max }` range, and `optionalCapabilities`. The server refuses each other request before `runner.hello` with `invalid_protocol`.

The server answers with a welcome: `protocolVersion`, the highest version in both ranges, and the `optionalCapabilities` of the server. The server registers the runner by the `runnerId` of its `runner.hello`. A runner that the server knows keeps its record.

When the two ranges do not overlap, the server answers with `protocol_mismatch` and closes the link. The message gives both ranges. The next action names the side to update: the side with the older range updates to the OpenDucktor version of the other side.

An `invoke` request has a `command` and `args`:

- The server calls a runner operation of `RUNNER_OPERATIONS` in `packages/contracts/src/runner-operation-schemas.ts`.
- The runner calls a server request of `SERVER_REQUESTS` in the same file.
- `SERVER_RUN_RUNNER_COMMANDS` in `packages/contracts/src/runner-command-names.ts` lists the runner commands that the server runs, such as `git_create_worktree`, whose copy paths are server settings. The server relays each other runner command, the commands of `RELAYED_RUNNER_COMMANDS`, to the runner unchanged. The server first checks the command input with the strict contract input in `RUNNER_COMMAND_INPUT_SCHEMAS`.
- The router runs each host command with `dispatch`. The router checks the command name, and the command handler checks the args at runtime.
- The client `HostCommandInvoke` and the test helper `invokeHostCommand` check the args of a runner command at compile time with `HostCommandInput` in `packages/contracts`. A runner command without its `runnerId` does not compile.

Each operation and each server request has an input schema and a result schema. Each end reads the request frames, the input, and the result of the other end with `readWire`, so it skips a field that it does not know. The runner reads the input of a relayed command in the same way, with its schema in `RUNNER_COMMAND_INPUT_SCHEMAS`. An input with a value that the receiving end does not know, such as a new enum value, fails with a `HostValidationError` that names the operation or the command and tells the user to update. The host channel between a client and the server keeps its strict input schemas. A failed operation sends its typed host error as `hostErrorTag`, `hostErrorClass`, and `hostErrorFields`. The calling end makes the same error class again from these fields. An error of a class that it does not know, a refusal, and a lost link become `RunnerOperationError`, which keeps the error response of the other end. A remote port wraps a failure of another error type in a `HostOperationError` that keeps the failure as its cause, so a client gets the error response of the runner unchanged.

An operation can have an event schema, such as the progress steps of a worktree start. The caller asks for the events with `events: true` in its `invoke` request. Without it, the operation runs without events. The other end sends each event as an `operation_event` frame with the request `id` in the header and the event as the JSON body. The transport keeps the frame order, so each event arrives before the answer of its request. The caller reads each event with the event schema and `readWire`. It skips an event of a kind that it does not know, and an event that it cannot read fails the request.

A worktree preparation, such as `worktreeStart.prepareTask`, sends its outcome as a `prepared` or `failed` event, so its caller always asks for the events. The operation is `cancellable`. A cancel before the outcome interrupts the preparation, and the runner rolls back what the preparation created. The runner stop interrupts each preparation without an outcome in the same way, before it stops the terminals. The operation continues after the outcome until each worktree action that continues in its terminal has its result.

A hold keeps a resource of the runner for the life of its call. `worktreeGate.hold` holds worktree gates. `runtimeAdmission.hold` holds a runtime admission. `runtimeHost.holdSettingsChange` holds the reservation of a runtime settings change. A hold is `cancellable`. It sends an event when the runner holds the resource. The server ends a hold with a cancel. A closed link also ends each hold, so the runner keeps no resource for a server that is gone. A runtime lifecycle action that cancels a held admission sends `cancelled` with the error of the cancel, and waits until the server stops its work and cancels the call. During a held settings change, the server calls `runtimeHost.checkSettingsChange` and `runtimeHost.applySettingsChange` with the `changeId` of the `reserved` event, so it can write its settings between the check and the apply.

A runner holds a resource of the server in the same way. `admission.processStartHold` counts a process start of a workspace on the server. The server sends `admitted` when it counts the start. The runner cancels the call when the start ends. A closed link also ends the call. Then the server no longer counts the start.

The server decides the role policy of each workflow session. `live.startSession`, `live.forkSession`, and `live.resumeSession` send it in `rolePolicy`. The runner binds it to the session that the control starts or resumes. A failed resume gets its previous policy back. A resume with a null `rolePolicy` keeps the policy that the session has.

The runner sends the host events of its sessions, terminals, and browser in `host_event` frames, with the envelope as the body. The server sends them to its clients. It skips an event that it cannot read. The runner sends the live changes of one adapter batch between a `host_event_batch` frame with `boundary: "start"` and one with `boundary: "end"`. These frames have no body. A batch that starts while another batch is open joins it. The batch frames are not session facts, so the journal cursors do not count them.

The runner sends its session facts as a journal. Each fact goes in a `journal_frame` frame: the header has the `cursor` of the fact, and the body has the fact. The cursors start at 1 at each start of the runner and have no gaps. The server applies the facts in cursor order. It skips a fact that it cannot read, but it counts the fact as applied. When a cursor is not higher than the last cursor, the server closes the link.

The runner advertises `filesystem.media_stream.v1` for [media streams](#media-streams). The server checks this capability before it forwards a read with `mediaPreview: true`.

The runner advertises `session.worktree_leftover.v1` for `sessionWorktree.readLeftover`. Without it, the server cannot archive a session with the removal of a folder that Git dropped. The user can still archive it and keep the folder.

The runner advertises `git.branch_included.v1` for `git.isBranchIncluded`. Without it, the pull request sync keeps the worktree and branch of each session and task that it closes after a merge.

The runner advertises `live.side_chats.v1` for `live.sideChatFork` and active fork targets. The server sends these requests only after it accepts the capability.

The server advertises `session.subagents.v1` to clients only when the runner supports `live.subagents.v1`. With this capability, the runner can verify a parent or handoff source, enforce a delegated activation, and return its permission binding. Only the server can identify an automatic notice. Without this capability, the server omits the subagent tools from workflow prompts, launch policies, and `session.policyRead` replies.

The server advertises `session.draft_tools.v1` to clients only when the runner supports it. The runner sends `draft: true` in `owner.read` when it checks the owner of a browser tab of a draft.

The server advertises `runtime.model_selection.v1` only when the runner supports it. The server rejects unsupported edits to a profile's model list before it commits them.

`RUNNER_PROTOCOL_VERSION` changes only for a breaking change. The runner protocol uses the [change rules](remote-protocol-versioning.md#change-rules) and the tolerant reads of the remote protocol, as [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md) defines. A new runner operation or server request needs an optional capability, because an older end answers it with `function_unavailable`.

The server calls `sessionImport.dispose` when an import ends only if `sessionImport.inspect` returned `canDispose: true`. The runner releases the inspected source if the server did not attach it. An attachment releases its own source.

## Reply size and compact reads

A remote host refuses a command reply that is larger than 32 MiB, `REMOTE_MAX_REPLY_BYTES`, with `reply_too_large`. A refused reply to a read fails only that read with `RemoteReplyTooLargeError`, which has the code `consumer_overflow`. A refused reply to a mutation fails with `outcome_unknown`, because the host ran the mutation. The connection stays connected, and the client sends neither command again. Reconnect recovery treats this error as an error of its read, not as a lost connection, so the read's view shows it. This does not apply to the recovery steps that must finish before the connection is ready, such as the live session attach and the task stream setup. An oversized reply in one of these steps still fails the connection attempt. The local web runner has no reply limit. File reads over HTTP keep the 32 MiB client limit.

Session history grows with each tool call, so remote clients ask for compact history. With `toolDetails: "on_demand"`, `agent_runtime_load_session_history` cuts each string longer than 1024 characters in the `input`, `metadata`, `output`, and `resultContent` of a completed or failed tool part to its first 1024 characters. The host sets `detailsOmitted` on each part that it cut. Its `input` flag says that the host cut `input`. Its `output` flag says that the host cut `output`, `resultContent`, or `metadata`. A client shows a loader only where it shows a cut detail, such as the tool details panel of the desktop or an Input or Output box of the mobile app. Most row summaries read only the first characters, so they do not change. A summary that shows the `message` or `result` field of a JSON output longer than 1024 characters shows the start of the raw output instead. The full output shows when the user opens the details of the row.

The host keeps these parts and fields whole:

- Running and pending tool parts, because live events still update them.
- Tool types `question`, `todo`, and `file_edit`, because their rows read all their data.
- The outputs of `odt_search_tasks`, `odt_create_task`, `odt_update_task`, and `odt_set_task_artifact`, because their rows parse these outputs.
- `error`, `preview`, `title`, file diffs, file content, and computer use data.

When the user opens a cut detail, the client reads the full part with `agent_runtime_load_session_tool_part`. Its input is the policy-bound session reference with `partId` and `callId`. The host gives both IDs to the history read of the runtime and returns the matching part. Codex 0.163.0 or later reads only the item of the part from a paginated thread that is not a fork. Each other read loads the full history. A part that is no longer in the history fails with `invalid_input`.

The remote client asks for compact history only from a host with `history.tool_details.v1`. It adds `toolDetails` to each history read when it sends the read on such an admission. An older host does not know the field, so the client reads full history from it. A local client never sends `toolDetails`.

A client can list `history.subagents.v1` in its optional capabilities to read only the subagents of a session. With `content: "subagents"`, `agent_runtime_load_session_history` returns only the messages that hold subagent parts or subagent runs, with only those parts and no text. The Subagents tab and the mobile Subagents sheet use this read for each session of the subagent tree. Without the capability, the client shows only the subagents that it already has and tells the user to update the host.

A client can list `history.compact_pages.v1` in its optional capabilities to load transcripts in bounded compact pages through `agent_runtime_load_session_history_page`. Compact pages strip file edit diffs, file content bodies, large edit inputs, computer use base64 screenshots, completed read/list/search/bash outputs, redundant assistant text, redundant user display parts, and non-stop step parts. They keep row summaries, failure preview lines, exit codes, file paths, line counts, raster image slots, and whole-output workflow tools. Stripped file edits, tool details, and screenshots load on demand through `agent_runtime_load_session_tool_part` when the user opens a card or scrolls an image strip into view. A local client uses the same pages for the chats of Claude and Antigravity. See [history](runtime-integration-guide.md#history).

`agent_runtime_load_session_history_page` reads runtime history without an adapter message limit and applies `includeSystemPrompt`. It compacts each returned message and slices backwards from `beforeMessageId` (or from the end when omitted) within `limit` and `maxBytes`. When a page does not reach the start of the session, the host snaps the start forward to a clean turn boundary when possible. A missing `beforeMessageId` fails with `invalid_input`. A `beforeMessageId` at index 0 returns an empty `messages` array with `hasEarlier: false`. Otherwise, each page returns at least one message and bounds any oversized single message so the reply stays below `REMOTE_MAX_REPLY_BYTES`. Each reply includes `hasEarlier`, `nextBeforeMessageId` when earlier messages exist, and `totalMessages`. Tail reads (without `beforeMessageId`) also include full-history `pendingQuestions`.

A client can list `tasks.shared_workflow.v1` in its optional capabilities. On that admission, the host can send the `tasks_list` result as `{ projections, tasks }` when the table reduces the result size. Each projection contains `workflow`, `workflowSteps`, `availableActions`, and `agentWorkflows`. Each task carries the other task-card fields and a zero-based `projection` index. The client validates these fields and reconstructs complete task cards in the same order. Clients that omit the capability receive the task-card array. Clients that request it accept both formats.

## File previews, downloads and saves

`filesystem_read_text_file`, `filesystem_prepare_file_download` and `filesystem_write_text_file` use the same path checks. They can access files that Git ignores.
The runner checks that the requested path and the resolved target stay inside the selected directory.
A chat request uses the saved session directory. A request without a scope requires a Git checkout. The `local` scope lets local and paired clients preview, stream, download and save files outside a checkout.
A save requires an existing text file with the same revision. If the client sends an expected branch, the runner also checks that branch before it writes.

## Media streams

A client that negotiated `filesystem.media_stream.v1` sends `mediaPreview: true` with `filesystem_read_text_file`.
The runner checks file access and returns `kind: "media"`, the media type, size, date, and revision. It reads no file contents.
The authenticated host channel adds a random `streamId` for this file, scope, and revision. A channel keeps up to 128 of these identifiers in memory.

Native audio and video players cannot set the admission headers. The stream URL grants read access to that revision while the channel and admission are open. Keep this URL private.
The host checks the requesting origin and the channel lifetime. The private web runner also checks its app cookie.
A stream URL contains no file path, host token, or connection ID.
On each request the runner checks file access again. The embedded runner file adapter checks the revision of the open file before it streams any bytes.
A closed channel or revoked admission stops the stream and invalidates its URLs.

### File downloads

A client that negotiated `filesystem.file_download.v1` sends `filesystem_prepare_file_download` with `runnerId`, `rootPath`, `relativePath`, and an optional `scope`.
The runner returns the size and revision of the file and reads no file contents. It has no size limit.
The host channel adds a `streamId` in the same registry as media leases, with the same channel limit and lifetime. The stream sends `application/octet-stream`. An empty file returns `200` with an empty body.

### Native clients

The remote host gives an empty origin to the leases of a channel without an `Origin` header, and to the leases of each connection whose hello has `clientKind: "mobile"`. The mobile app is a native client: its Android socket sends the host origin, but its stream requests send no `Origin`. A lease with an empty origin accepts only a request that sends neither `Origin` nor `Sec-Fetch-Site`. Browsers always send `Sec-Fetch-Site`, so a browser cannot use the lease of a native client.

### Byte ranges

The player can request a single byte range, including an open end or a suffix. The host returns `206` with `Content-Range` for a valid range and `416` for an invalid range. A full read returns `200`.
The host streams the response with backpressure. The host channel reply size limit applies only to the metadata.

## Portable client and recovery

Remote browser task assets and staged previews use the current client's admission header. The browser bridge returns Blob data with the host's media type. TanStack Query shares each resource read while views use it, and removes inactive resource data with `gcTime: 0`. Each view creates its own Blob URL and revokes it when its source changes or the view closes. Closing the last view also cancels an unfinished resource read. These reads keep the existing asset and staged-file limits and access checks.

Resource query keys include the connection generation. A new admission starts new resource reads. A resource failure stays visible in its view and does not fail the current-work recovery barrier. Electron and the private browser keep their existing resource URLs and protocol or local HTTP delivery.

A client app uses `createRemoteHostConnection` from `@openducktor/frontend-core/recovery/remote-host-connection`.
Supply the endpoint, the client app version, a `RemoteTransport`, and the query client of the same `ClientConnection`.
It wraps `createRemoteHostClient` from `@openducktor/host-client/remote` and owns the recovery barrier below: task stream owners, live attachments, registered platform owners, the notification replay relay, and the refetch of active reads.
Pass the result as the host of `createClientConnection`, with `releaseHost` set to disconnect the remote client. Disposing the connection releases the admission and sends no host command.
Desktop and web clients store remote-host drafts in connection memory, so two hosts never read each other's drafts, even with identical repository paths. They set `saveDraftsOnDispose: false` for this storage, so disposal does not wait for draft attachment uploads. Before the transport closes, disposal sends `workspace_session_draft_release` for each draft that has terminals or web pages. For a draft that starts, the host first waits for the result of the start. A client that crashes or loses its network cannot send it, and those terminals then run until the host stops.
The mobile app stores the drafts of each saved host on the device, in a separate store for that host. Drafts keep the size limits and the 7-day expiry of desktop local drafts and survive app restart, host switch, and connection loss. The app saves the drafts when it goes to the background and before a host switch. Its connection sets `saveDraftsOnDispose: false`, so a removed host or discarded drafts upload no attachment. Removing a saved host deletes its store. See [the mobile app](../apps/mobile/README.md#host-connections).
Electron and the browser use the same module through `createRemoteShellBridge`.
The portable entry point uses no React, DOM, Node API, browser cookie bootstrap, or runtime SDK.
A native adapter can supply streaming HTTP, such as `expo/fetch`, and its platform WebSocket factory for the host channel and terminals.
The native app must supply redirect rejection, normal certificate validation, cancellation, and binary socket frames.
A standard JavaScript socket factory alone does not prove native redirect rejection.
The mobile app in `apps/mobile` supplies these guarantees through its own native HTTP module and the platform WebSocket. [ADR 0012](adr/0012-build-the-mobile-client-as-an-expo-shell-over-frontend-core.md) records the decision.

Subscribe to state, host events, and notifications before `connect()`.
The connection reports `connected` after compatible admission, host replay completion, notification attachment, and application synchronization.
The synchronizer receives the generation, AbortSignal, current descriptor, previous host instance ID, and host replay gap information.
Restore selected task streams and live or terminal attachments before current-state reads.
Await owned task `ready` promises only after state application has acknowledged the captured replay boundary or its replacement snapshot boundary.
Later live events do not extend that barrier.
The remote host connection uses the task and live-session state owners, the notification replay relay, and the active TanStack Query reads of its own client connection.
Recovery does not refetch reads that set `meta: { skipHostRecovery: true }`, such as resource reads and the remote access state of this device.
After a failed first attempt, the first successful admission also recovers mounted state owners, even when no previous host instance ID exists. Fresh bootstrap reads keep their initial path so they do not wait on their own connection barrier.
Reconnect listeners return the recovery promises that must finish before remote work unlocks.
The runtime status owner returns its baseline recovery because its Query observer does not fetch on its own.
Recovery waits for the latest owned baseline if a host event replaces the read, and a failed baseline fails the connection.
Autopilot returns its held-outcome read and application.
Selected terminal owners join synchronization through `subscribeRecovery` before current-state reads.
They wait for the attachment snapshot and consumption through its output boundary, or an explicit lost-terminal result.
Later output does not extend that boundary, and terminal restoration fails after a 10-second deadline or a protocol failure.

Discovery, negotiation, resource responses, and channel or terminal setup have bounded deadlines.
Task stream requests have no fixed deadline, because a large message ahead of their answer can hold it back on a slow link. A channel without frames for 45 seconds is lost, so recovery does not wait forever.
Host commands use the connection's cancellation signal and the caller's optional signal, and have no fixed client deadline.
The host sends the command result when work completes.
The client reports state and event listener errors without stopping connection or event delivery.
Established channels remain event-driven.
A channel that stays silent for three heartbeats is a transport loss.
An HTTP request that the host refuses with `connection_expired` is also a transport loss, because the host no longer knows the admission and ran no work.
Changing browser tabs keeps the live host connection and work state. One page owner pauses a remote connection in the browser's back/forward cache and resumes it when visible. Notification owners stay alive during that pause.

A cached page reloads if the selected host changed or its previous client was released. Local clients release their owners on cache entry and rebuild on history restore. Leaving the page closes the client and its notification owners.
Transport loss cancels old-generation handles and permits active reconnect with exponential backoff capped at 15 seconds, or manual `retry()`.
`setActive(false)` and `disconnect()` cancel attempts.
Permanent endpoint, protocol, capability, TLS, and local network failures require correction and explicit retry.
A synchronization failure retries with the same backoff, and the connection state keeps its failure, so the user can see it.
In synchronization, a recovery read that the host answers with an error shows that error in its view. Only a lost connection fails synchronization.
The browser transport reports `transportCause: "local_network"` when the browser blocks Local Network Access before the host first answers.
Same-host reconnect resumes retained cursors; a replay gap requires the affected current state.
A new host instance replaces stale live state and old handles.

Terminal owners receive connection loss and can reattach to surviving terminals.
After host restart, old terminal IDs report loss; clients must not recreate the terminal or replay its input.
A lost command result or terminal input delivery reports `outcome_unknown`.
Read current host state to establish its outcome when possible.
Never resend a mutation or terminal input automatically.
A command in `HOST_READ_COMMAND_NAMES` only reads host state. After a lost reply, the client waits up to 30 seconds for the reconnect and sends the read again. A host that ends an admission closes its channel, so a refused read also follows the reconnect.
A read sent while the client reconnects by itself waits until it connects, after the recovery barrier. A read of the barrier runs at once.
A result that does not match the command schema reports `invalid_protocol` and keeps the connection.
`confirmEventStream()` resolves true when the host channel delivers a frame by its next heartbeat, and false when it stays silent. A client calls it after a device pause, such as a locked screen, and reconnects on false.
