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

Desktop and browser hosts can enable a remote listener. A [solo headless server](web-runner.md#run-a-solo-server) starts the same listener without a frontend or an embedded runner. It identifies its shell as `web`. Use `server pair` and `server stop-pairing` locally to control its pairing window.
Both shells use `@openducktor/remote-host` and the same command router, event journal, host channel, task and notification streams, terminal service, and resource readers as their local frontend.
Each Electron window opens the host channel of its own host on a loopback listener. Preload IPC keeps only shell functions, such as terminals, browser tabs, updates, and notifications.
Closing the Electron window still stops its host and all remote connections.

Desktop and browser hosts disable remote access by default. The operator selects Add device to request a code. Add device opens a pairing window with one six-digit code that approves one new client. The window closes when a client pairs, after five minutes, after five wrong codes, when the operator selects Stop pairing, or when Remote control stops. The operator state reports why the last window closed in `pairingEnd`: `paired`, `expired`, `refused` after five wrong codes, or `stopped`. While the operator keeps the pairing view open, an expired code gets a new one at once, and the old code stays dimmed until the new one arrives. A pairing shows Device paired, and five wrong codes show why pairing stopped. A closed window refuses every code, so code guessing never outlasts one operator request. The view asks for the next code with `startPairing({ renew: true })`. A renewal of an open or expired window keeps the count of wrong codes, so a view that stays open gives no fresh guesses. Add device sends no `renew` and starts a new count. Approval needs no separate host click. The pairing view shows two numbered steps: the host address with Copy, then the code. The QR code tab shows the same address and code for the mobile app, and the QR code is created only when the operator opens that tab. Copy address copies no secret. Pairing QR codes contain the address and current code, never a saved credential.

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

The client endpoint must use `http` or `https`, include the work mount path, and contain no credentials, query, fragment, wildcard, loopback hostname, or zero port.
A headless server can listen on loopback and accept a local runner there. Use a public endpoint for other machines and for client pairing.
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
Preserve the query string of the channel upgrade. Forward WebSocket upgrades for `/channel`, `/terminal`, `/runner-stream` and `/runner/link`. Preserve client subprotocols and runner `Authorization` headers. Allow streaming file responses. Exclude credentials from proxy logs. The server checks the request host and path. Forwarded addresses grant no authority.
Do not redirect work requests; configure clients with the final endpoint.
Keep the configured browser origin and Host header in the allowlists.
Native HTTP requests can omit Origin; browser headers do not identify a device.

## Compatibility

The current remote protocol is `25`, as `REMOTE_PROTOCOL_VERSION` in `packages/contracts` sets.
A host and a client connect only when they use the same protocol version.
The protocol version is independent of app release versions.
A host and a client can use different app versions in the same protocol version.
Version 21 adds tolerant reads of host data. A client of an earlier version cannot connect to a version 21 host.
Version 22 removes `displayRules` from workflow steps. Clients work out the step display from review verdicts and the `blocked` state.
Version 23 introduced `workspaceId` for workspace identity and `runnerId` for machine resources. The only runner was embedded.
Version 24 removes `description` from MCP task summary tool outputs. Older clients parse those outputs with strict schemas and cannot render new task cards.

Version 25 replaces the singular `checkout` with `checkouts` in workspace records and settings. Each entry has a `runnerId` and a nullable `checkout`. The server retains a binding when its runner cannot supply current machine data. Earlier clients must update before they can connect.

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
| `git.file_patch.v1` | Read a file patch with `git_get_file_patch` when the Git list sends `deferredPatch`. |
| `runners.manage.v1` | Manage registrations, select a machine for launch, settings, imports and worktrees. |
| `checkouts.manage.v1` | Set up or attach folders and clones. Review and edit checkout settings and trust. |
| `workspace.cloneRepositories.v1` | Use `workspace_clone_repositories_list` to search repositories before workspace setup. Call `gitlab_accounts_list` without `instanceUrl` to list the saved accounts of every instance. Use the `azure_organization_connection_*` commands to search one Azure DevOps Services organization and connect the new workspace. Use `git_cancel_clone` to stop a running clone. |
| `theme.read.v1` | Read the server theme with `get_theme` without contacting a runner. |
| `workspace.branch_auto_update.v1` | The host reads `branchAutoUpdate` in workspace settings and in `workspace_provider_setup_commit`. It serves `branch_auto_update_status_get` with `workspaceId`, and `branch_auto_update_run` with `workspaceId` and `targetRunnerId`. It publishes `openducktor://branch-auto-update-updated`. A client without it hides the option and sends neither the field nor the commands. See [Automatic branch updates](git-comparison.md#automatic-branch-updates). |
| `task.restore_worktree.v1` | Read the available task branches and [restore a missing worktree](task-workflow-actions.md#restore-a-missing-worktree). |
| `workflow.source.v1` | Select a repository workflow by checkout and revision. |
| `resources.streams.v1` | Stage attachments and request runner images and HTML previews. |
| `processes.v1` | List and stop workspace processes on the authorized runner. |
| `usage.aggregate.v1` | Read one usage window across runners with named gaps. |
| `usage.sources.v1` | List enabled usage sources on one runner. |
| `usage.runners.v1` | Send `targetRunnerId` on `usage_report_read` to read one runner. Send `readyRunners: true` to get the runners that are ready, with the others in `pending`. A client without it hides the runner menu and waits for all runners. |
| `runner.resources.v1` | Read the CPU, the memory, the disks, and the alerts of one runner machine with `runner_resources_read`. The host reads `notifications.runnerResourcesLow` and sends `runner.resources_low` notifications. See [machine resources](processes.md#machine-resources). |
| `host.channel_open.v1` | Start [event replay during the channel upgrade](#portable-client-and-recovery). |
| `host.channel_probe.v1` | The host answers a `probe` request on the current channel with a `null` result and the same request ID. The request runs no command. |
| `model.runner_favorites.v1` | Set or clear one favorite. The change applies to all runners, or to the exception that the named runner has for the model. |
| `model.settings.v1` | The host keeps the model choices and the global default models for all runners. It serves `model_settings_read` and `model_settings_update` and publishes `openducktor://model-settings-changed` with the complete settings. An update has one edit: `choices` for a list of models, `default` for one default, or `reset` for all exceptions of a runner. Before an edit turns models off, the host reads the defaults of every open repository. If the edit breaks a default, or if a repository does not answer, the host saves nothing. It returns `unconfirmed` with the impact. The client asks the user and sends the edit again with this impact in `confirmed`. The host asks again when the edit breaks more than that. `aliases` gives the other IDs of the edited models, because a default can use one. `runnerId: null` edits the level of all runners. The effective repository config includes the levels below the repository in `inheritedModels`. A client without this capability gets no Models page. |
| `session.side_chat_start_id.v1` | Supply a side chat ID before a start. |
| `agent.queue_dismiss.v1` | The host accepts the `dismiss` action in `agent_session_message_queue_manage` for messages with unknown delivery. The client offers Dismiss when the host supports it and asks for confirmation before sending the action. |
| `filesystem.media_stream.v1` | Read audio and video metadata and play a file through [media streams](#media-streams). |
| `filesystem.file_download.v1` | The host serves `filesystem_prepare_file_download` and sends the bytes of the file through [media streams](#media-streams). A client without it disables file downloads and tells the user to update the host. |
| `filesystem.external_streams.v1` | The host also supports media streams and downloads outside the working directory. Each action still needs its own capability. |
| `history.tool_details.v1` | The host reads `toolDetails: "on_demand"` in a session history read and serves `agent_runtime_load_session_tool_part`. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `history.compact_pages.v1` | The host serves `agent_runtime_load_session_history_page` for compact paged session history. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `history.subagents.v1` | The host reads `content: "subagents"` in a session history read. See [reply size and compact reads](#reply-size-and-compact-reads). |
| `session.html_previews.v1` | The host stores published session HTML previews in a workspace folder and serves `session_html_preview_read`. |
| `session.subagents.v1` | The host serves `subagents_list`, `subagent_stop`, and `subagent_result_resend`. It can publish `subagent_link_changed`, `subagent_run_changed`, and optional `subagentRuns` in snapshots and parent history. A verified child prompt can include `delegatedRun` in its history. Clients can offer model mentions and send `requestInstanceId` for child question replies. |
| `session.side_chats.v1` | With `session.mentions.v1`, the host serves `side_chat_start`, `side_chats_list` and `side_chat_discard_unused`. It publishes `side_chat_record_changed` on the session stream. Set `includeSideChats` on `session_directory_list` to search or resolve side chats. |
| `session.side_chat_titles.v1` | With `session.side_chats.v1`, the host serves `side_chat_update_title`. Send `workspaceId`, `id` and the action `rename` with a title or `regenerate` without one. The host publishes the new title in `side_chat_record_changed`. |
| `session.snooze.v1` | The host keeps session snoozes. It serves `session_snoozes_list` with `workspaceId`, `session_snooze_set` with `chat` and `wakeAt`, and `session_snooze_wake` with `chat`. A wake time must be after the host clock, and `null` snoozes until the session needs the user. The set and wake commands return no data. Each change publishes `session_snooze_changed` on the session stream with `chat` and `snooze`, which is `null` when the snooze ends. Only the wake time sets `timedWake: true`. The host reads `notifications.snoozeEnded` for the **Snooze ended** notification. A client without the capability hides Snooze. |
| `session.pull_requests.v1` | The host links pull requests to Workspace Sessions from their branch and sends `pullRequest` and `pullRequestMergeAction` on the session record. It serves `workspace_session_set_pull_request_merge_action` with `workspaceId`, `sessionId`, and `pullRequestMergeAction`, where `null` follows the global setting. It reads `git.sessionPullRequestMergeAction`, `notifications.sessionAutoArchived`, and `notifications.sessionAutoArchiveBlocked`. A client without the capability shows no session pull request choice and no setting rows. |
| `workspace.no_project.v1` | The host has [No project](#no-project). |
| `session.mentions.v1` | The host serves `session_directory_list` and runs the session tools. A `sessionIds` read returns `matches`, the entry of each requested ID, so a client reads all chips of a view in one request. A client without it shows no session rows in the `@` menu and keeps pasted session links as text. |
| `session.directory_context.v1` | With `session.mentions.v1`, the host accepts the optional `context` field on `session_directory_list` to rank `@` session autocomplete for the active task or chat family and exclude the current session. A client without it omits `context` and filters the current session locally. |
| `agent.assets.v1` | The host serves the agent asset commands: `agent_assets_list`, `agent_assets_mcp_connections`, `agent_asset_save`, `agent_asset_delete`, `agent_asset_set_enabled`, `agent_asset_mcp_sign_in`, and `agent_asset_mcp_sign_in_result`. A client without it hides the Agent assets page. |
| `browser.remote.v1` | Live views, host pages, port streams and browser events from registered runners. A mobile client includes `tapId` on pointer release. Only that view receives the matching `tap_result` with the final focus state. A live view confirms a clipboard write with `cut_result` for Cut. File chooser uploads include `browserUpload` with `tabId` and `promptId` in `workspace_stage_local_attachment`. Check the server and runner separately. |
| `browser.viewport.v1` | The host keeps a page size for each browser tab, reports it in `BrowserTabSummary.viewport`, and serves `browser_tab_set_viewport`. |
| `git.pull_request_search.v1` | The host serves `repo_pull_requests_search`, the read of the `#` pull request picker of the composer. A client without it shows the picker with a notice to update the host. |
| `workflows.designer.v1` | The host has the built-in `Workflow designer` role. It reads `expectedDraftUpdatedAtMs` and `expectedLatestVersion` in `workflow_draft_save`. |
| `runtime.profiles.v1` | The host supports named runtime profiles, optional `runtimeProfileId` fields on runtime and session commands, `runtimeProfiles` in settings and runtime status, and `usageSourceId` / `sources` / `bySource` on usage reports. Older clients without this capability use the default profile projection. |
| `repository.shared_files.v1` | The host reads and writes the shared files of a checkout: `workspace_get_shared_repo_settings`, `workspace_save_shared_repo_settings`, `workspace_set_shared_repo_settings_trust`, `workflow_repository_save`, `workflow_repository_versions`, and `workflow_repository_remove`. A client hides the repository controls on a host without it. |
| `session.mcp_servers.v1` | The host serves `session_mcp_options`, `agent_runtime_load_session_mcp_servers`, and `workspace_session_set_draft_mcp_servers`, accepts optional `mcpServerOverrides` on session launch and fork commands, accepts optional `workingDirectory` on `agent_assets_mcp_connections`, and publishes optional `mcpNotices` on live session snapshots. Clients require both `agent.assets.v1` and `session.mcp_servers.v1` to show per-session MCP controls. |
| `session.draft_tools.v1` | The host runs terminals and browser tabs for a new session draft. It accepts the optional `draft` field on `terminal_create`, `browser_tab_open`, and `browser_tab_start`, accepts the optional `sessionId` and `firstMessageComments` on `workspace_session_launch` and saves the session under `sessionId`, and serves `workspace_session_draft_busy_terminals`, `workspace_session_draft_release`, and `workspace_session_first_message_comments`. A client without it shows no panels on the draft page and sends none of these fields. |
| `session.composer_predictions.v1` | The host accepts the `chat.composerPredictions` setting and publishes the optional `composerPrediction` field on live session snapshots. A client without it hides the setting. A client that reads no prediction shows its normal placeholder. |
| `chat.tool_group_visible_calls.v1` | The host accepts the `chat.toolGroupVisibleCalls` setting. Without it, a desktop or browser client hides the setting and shows the default count. The mobile app does not use it, because each device keeps its own count. |

Discovery returns `shell`, `appVersion`, `hostInstanceId`, `hostId`, optional `serverId`, `accessPolicy: "pairing"`, and supported protocol versions with capability names.
`hostInstanceId` identifies the live host run; it is not a durable trust identity.
`serverId` identifies the server store for runner registration. `hostId` identifies the host approval scope across restarts. It grants no access. Legacy descriptors can be read only to report which peer needs an update. A remote connection requires protocol 20, pairing support, and a stable scoped host ID before the client sends proof.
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
  "optionalCapabilities": ["agent.queue_dismiss.v1", "history.tool_details.v1", "history.compact_pages.v1", "session.html_previews.v1", "agent.assets.v1", "git.pull_request_search.v1", "runtime.profiles.v1", "repository.shared_files.v1", "session.mcp_servers.v1", "session.directory_context.v1", "session.mentions.v1", "session.side_chats.v1", "session.side_chat_titles.v1", "session.snooze.v1", "session.pull_requests.v1", "session.composer_predictions.v1", "chat.tool_group_visible_calls.v1"]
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
Each client resource read, host channel and terminal upgrade needs a current negotiated connection. [Runners use separate routes and proofs](#runner-registration).
Except for the native player requests under [media streams](#media-streams), admitted HTTP clients send `x-openducktor-connection-id` and `Authorization: Bearer <connectionToken>`.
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
| `GET R/runner-stream` | Upgrade to `openducktor-runner-stream.v1`. |
| `GET R/terminal` | Upgrade to terminal protocol 3. |
| `GET R/task-assets/{workspaceId}/{taskId}/{scope}/{assetId}` | Read a registered task asset. |
| `GET R/media-preview/{streamId}` and `HEAD R/media-preview/{streamId}` | Read one authorized audio or video file or a byte range of it. |
| `GET R/local-attachment-preview?runnerId={runnerId}&path={stagedPath}` | Read a staged or queued file from its runner. |

Startup progress uses `openducktor://session-startup-progress` on the host event name `startup`. Each event carries a cumulative operation snapshot. Its replay gap is separate from task, browser, and runtime events. Clients establish the event subscription before they send a tracked startup command.

Remote protocol `3` also carries initial terminal command outcomes in terminal summaries. Terminal frames use protocol `3`. A host and client must both support `terminal.v3`; admission refuses a mismatched version with update guidance.

Command validation, workflow transitions, approvals, selected-runtime resolution, session ownership, and resource limits stay in host services.
A lease ID alone cannot access another connection's task stream.
Resource responses retain the host's access restrictions and private no-store headers.
Shell functions `open_external_url`, `system_open_directory_in_tool`, and `system_open_file` are unavailable remotely.
Remote `system_list_open_in_tools` calls return an empty list so clients do not offer host applications that they cannot launch.
Launcher shutdown, installation, and updater controls have no remote routes.

Each runner stream socket carries one stream. The client sends an `open` frame with `runnerId` and a `browser_view` or `port` resource. The server checks admission and registration, then relays the resource over the outbound runner link. Data frames carry at most 64 KiB. The server grants credit as the runner link accepts bytes. The socket ends on `end`, `failed`, disconnection or revocation. Each link has separate limits of 32 views and 128 ports. Pictures use bulk capacity. Input uses terminal priority.

A runner with FFmpeg can advertise the optional `browser.video.vp8.v1` capability. A viewer can then send one `video` message with `codec: "vp8"` on its `browser_view` stream. Each subsequent encoded `picture` has `codec: "vp8"` and one raw VP8 frame in its body. The stream starts each video sequence with a key frame. The width and height in the message remain CSS dimensions. A picture without a codec is a JPEG. See [Live views](browser-tabs.md#live-views).

Socket upgrades offer the route protocol, `openducktor-connection.<connectionId>`, and `openducktor-authorization.<connectionToken>`. The route protocol is `openducktor-channel.v1` for `R/channel` and `openducktor-terminal.v3` for `R/terminal`. The server verifies both tags and selects only the route protocol. HTTP connection and authorization fields, when present, must agree with the tags. Browser and native WebSockets use the live token in the tags. Saved credentials never enter subprotocols or URLs.
Native upgrades can omit Origin or use the configured public endpoint origin.
Use the same runner ID, terminal ID, and last consumed sequence to attach to a surviving PTY.
Keep terminal protocol backpressure, replay, screen restore, overflow, and lost-handle meanings unchanged.
Terminal IDs and attachment state belong to a runner. The server routes `openducktor-terminal.v3` frames by `runnerId` to that runner's terminal service. It scopes metadata revisions to a runner instance. After a disconnect, it restores observations, output from the last acknowledged position and the latest size. It never repeats input. A new process needs a new baseline.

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

## Runner registration

The [server CLI and Settings](web-runner.md#connect-a-runner) use the same registration service. The operator can issue and cancel tokens. A local or paired owner can also list, rename, revoke and [forget](#forget-a-revoked-runner) runners. Names can change and can repeat. The server uses the stable runner ID for ownership.

| Method and route | Bearer proof | Result |
|---|---|---|
| `POST R/runner/register` | Registration token | `201` with the server ID, runner ID and new credential. |
| `GET R/runner/link` | Saved runner credential | Upgrade to a binary WebSocket. |

The runner discovers `serverId` before it sends a proof. It posts `serverId`, `runnerId`, `displayName`, `platform`, `appVersion` and `journalCursor`, the last fact of its journal. The server consumes a token once within 15 minutes under a database write lock. A general token admits a new ID. The server saves `journalCursor` as the applied cursor of this new registration, because the earlier facts of a forgotten machine name removed sessions. A recovery keeps the saved cursor. A recovery token admits only its revoked ID and cancels other recovery tokens for that ID. The runner must save the binding and credential before it connects.

These routes reject an Origin, a query, a client connection header or a WebSocket subprotocol. Use the exact endpoint over HTTPS and WSS. Off loopback, the runner requires explicit `--allow-http` consent for HTTP and WS. A redirect, new endpoint, changed server ID or TLS error cannot send the proof to a different address. A refused proof returns `401`. A store failure returns `503`.

Both ends send heartbeats and close a silent link. After a temporary disconnect, a registered runner reconnects with a backoff from 0.5 to 15 seconds. The backoff starts again at 0.5 seconds only after a link replayed the journal. Each attempt repeats discovery before the runner sends its credential. The runner also retries when the server does not accept runners at the address, for example while Remote control is off, or when the connection ends during the discovery response. It stops on a refused credential, a redirect, a changed server ID, a failed handshake, a journal that cannot start, malformed JSON, a wrong content type or an oversized response. The runner never repeats a registration attempt. A refusal requires [operator recovery](web-runner.md#restore-the-same-runner).

### Forget a revoked runner

A lost machine must not keep tasks and workspaces locked. `runner_forget_preview` counts the affected workspaces, tasks and sessions for the confirmation. A chat that moved between runtimes counts as one session. `runner_forget` deletes the registration. Both commands take `{ targetRunnerId }`, require `runners.manage.v1` and refuse a runner that is not remote or not revoked.

One transaction deletes the checkout bindings, recovery tokens, journal cursor, session records, side chats, turns, queues, handoffs and snoozes of the runner. Its tasks become unassigned and keep their workflow state and artifacts. A failure leaves every record as it was. The transaction also deletes the [model exceptions](host-database.md#model-settings) of the runner.

The server also removes the saved Azure DevOps connections that nobody can disconnect. It does this in each workspace that had a checkout on the runner, when every remaining checkout is online. It keeps only the connections of the folders of these checkouts. An offline runner does not report its folder, so its workspace keeps every connection. A failure of this step does not fail the command and reaches the server log. If only the lost checkout had a connection, connect an account for a remaining checkout.

The server then drops the live state of the runner and sends `snapshot_required` on each task stream, so clients read the tasks and their sessions again. It publishes `openducktor://runners-changed` with `bindingsChanged`. A runner that leaves this list takes its sessions with it, so a client removes its cached sessions and sends no request for them. Servers that share the root get the runner ID over local IPC and do the same for their clients.

A returned machine registers with a general token and its original store. It is a new registration without its earlier tasks and sessions. Its runner store can still have old checkouts. They grant nothing without a binding, and the user can link the same folder or another one.

### Registry and ownership

Subscribe to `openducktor://runners-changed` before reading `runners_list`. Each list has a host instance ID, a revision and the full runner list. Refresh after a replay gap or a new connection. Persisted registration does not imply a live connection. Two processes that share a server store can show different online runners.

When this server issues, revokes or redeems a registration token, it publishes a new runner list revision. Clients with pending connections read `runner_token_list` to update the setup screen. The event contains no token data.

A runner can be `offline`, `recovering`, `online` or `revoked`. Only the current link can serve a runner. Revocation invalidates its credential and closes existing streams across local server instances. A connected runner then stops with its agents and terminals. A disconnected machine keeps its processes until it next contacts the server. A command failure carries the runner ID, a kind such as `runner_offline`, a message and a next action. `outcome_unknown` means that the command might have reached the runner. Check the result before you repeat it.

The server checks runner IDs, workspace bindings and saved task or session ownership before it dispatches machine work. The first worktree or session assigns a task. `pendingRunnerId` reserves it while the outcome is uncertain. If this first launch fails and the runner removes the worktree that the launch created, the server clears the assignment. It keeps the assignment if the task has a saved session. Autopilot waits for that runner. A side chat stays on its parent's runner. A repository workflow source selects the reviewed revision for a task without assigning the task.

Task lists and board events include `startUnconfirmed: true` when a task still has a reservation and no host holds its placement guard. The server derives this optional field when it reads the card. The client keeps a second start blocked until a task update clears the reservation, even if the runner comes back online.

`workspace_workflow_get` without `targetRunnerId` adds the trusted workflow files of a workspace only when its one checkout that is not revoked is on the embedded runner. The server reads that checkout from its own disk, so a workspace board never waits on the link of a remote runner. A client gives `targetRunnerId` to read the workflow files of another checkout.

For an automatic choice, count offline runners and exclude revoked runners. The client and the server use the only eligible runner if there is one. Workspace operations, Autopilot and pull request sync count only runners with a binding to the workspace. An explicit selection or an existing owner takes precedence, even after revocation.

The server can reopen a workspace, read its saved settings, publish action notifications, unlink a pull request and delete a saved task session while the runner is offline. It can apply a workflow event without machine effects. An event with `worktree.reset` requires the assigned or pending runner if the task has one.

For `side_chat_update_title`, the server saves a manual rename of a used, writable side chat even when its runner is offline. Regeneration needs the owning runner to read the first question from runtime history. A failed regeneration keeps the saved title.

The server can reset, close or delete a task with no assigned or pending runner. This includes the tasks of a forgotten runner. When it deletes such a task, it closes the task's browser tabs on each online checkout. Cleanup for an assigned task requires its owner.

`workspace_clone_repositories_list` reads repositories on the server. For GitHub, it uses the active `gh` account. For GitLab, it takes the UUID of a saved account in `accountId` and calls the API of that account's instance. It refuses an HTTP instance, because only a repository can record HTTP consent. The account token stays on the server. For Azure DevOps, it takes the `connectionId` of an [open organization connection](#azure-devops-organization-connections). The command returns names and credential-free clone addresses. It needs no workspace. The runner uses its own Git credentials only after the user confirms a clone. A client can paste a Git URL without the search capability.

`workspace_checkout_attach` clones the configured repository of a workspace. The client sends `protocol`, `https` or `ssh`, and the server builds the address. A missing `protocol` means `https`. GitHub, GitLab.com and Azure DevOps Services have an SSH address. A self-managed GitLab instance or an Azure DevOps Server sets its own SSH port, and the configuration does not contain it. The server then refuses `ssh` and asks the user to clone on the runner.

A clone never waits for input. Git and SSH ask no question on the runner, so an unknown host key, a locked SSH key or missing credentials fail the clone. The error names the cause and leaves out the Git output, which can contain credentials. For an unknown host key, it gives the `ssh` command that saves the key, with the port of an `ssh://` address.

The clone uses the SSH command that Git selects for the destination folder and the repository address. So an `includeIf` section with `core.sshCommand` can select the SSH key of an account. The runner creates an empty repository in the new folder to read this setting and removes it before the clone.

`git_cancel_clone` stops the clone that runs into `destination` on the runner. The runner waits until Git ended and removes the folder that the clone created. The command that started the clone then fails, and the destination is free again. The result is `false` when no clone runs there, for example because it ended before.

`gitlab_accounts_list` returns account metadata without tokens to an authorized client. With `workspace.cloneRepositories.v1`, `{}` returns the saved accounts of every instance. `{ instanceUrl }` returns the accounts of one instance and needs no capability, so it also works with an older host.

`workspace_get_git_provider_context` without `targetRunnerId` checks provider access on the server. It reports `repositoryMappingValid` as `null` because it has no checkout to check. Supply `targetRunnerId` to check that runner's Git remotes.

The server reads pull request reviews, Azure DevOps connection status and area paths without a checkout. For Azure DevOps, it uses the saved connection that matches the workspace and repository. It ignores a cancelled or failed sign-in that saved no connection. A saved connection belongs to one checkout folder. When several match, the server uses the connection of an online checkout. It rejects the read when no online checkout has one. A repository search for a new workspace never chooses between the connections of two online checkouts. After a folder change, the server removes the connections of folders that no checkout uses now, when every checkout of the workspace is online. It does the same after the user [forgets a runner](#forget-a-revoked-runner). Settings can send `targetRunnerId` with `workspace_get_azure_devops_connection` and `azure_area_paths_list` to use the selected checkout's connection. A credential change requires a checkout. The credentials stay on the server.

Each checkout has its own [trust decision and overrides](host-database.md#shared-repository-files). Settings and model requests for a selected runner never substitute another machine. A favorite edit changes one model. `openducktor://model-favorites-changed` can include the effective favorites of every runner for the [settings cache](tanstack-query-cache-strategy.md).

`usage_report_read` asks online runners for one time window, or only the runner of `targetRunnerId`. It reports contributors with their totals and gaps. Process commands use the selected runner's ownership checks. Local shell actions such as Open In require the embedded runner.

### Azure DevOps organization connections

An organization connection lets a client search one Azure DevOps Services organization before a workspace exists. The server keeps it in memory. Azure DevOps Server has no search, so the client sends a pasted URL. These commands require `workspace.cloneRepositories.v1`.

| Command | Input | Result |
|---|---|---|
| `azure_organization_connection_open` | `organization`, `approved: true` and a `source` | `connectionId`, `organization` and `state` |
| `azure_organization_connection_get` | `connectionId` | The same fields with the current `state` |
| `azure_organization_connection_discard` | `connectionId` | None |

`source.kind` is `workspace` with a `workspaceId`, `sign_in`, or `pat` with the token in `pat`. Send `approved: true` only after the user allows the search of that organization and the reuse for the new workspace. Do not select a source for the user. A `workspace` source must be an open workspace that uses Azure DevOps Services in the same organization. The server compares organization names without case. It copies the saved connection into memory and does not change the source. No result contains a credential.

For `sign_in`, subscribe to `openducktor://azure-devops-connection-updated` before you open the connection. Match an update by the `attemptId` of the device code. The event does not name the connection. Read the connection once after the open and once after a reconnect. Do not poll.

`workspace_provider_setup_begin` accepts the ID in `azureConnectionId` for a clone. Send it only for a repository that the user selected from the list of that connection, never for a pasted URL. The server refuses a repository that is not in that list. After a failed clone, the same ID stays usable. After a successful begin, the setup owns the connection. The first `workspace_provider_setup_set` that selects the cloned repository uses it, and `workspace_provider_setup_discard` cleans it up. Before that, discard the connection when the user closes the form or changes the organization or the account.

## Runner protocol

The server and each runner talk through the runner protocol. The server is the part of the host that keeps tasks and shared data. A runner does the machine work, such as Git, terminals, and runtimes. Each desktop or browser host has one embedded runner on an in-memory link. A server can also accept outbound WebSocket connections from remote runners. Both transports use runner protocol `1`. See [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md).

`packages/contracts/src/runner-protocol-schemas.ts` defines the messages. The `@openducktor/contracts/runner-link` subpath exports the messages, the runner operations, and the server requests. The root export of `@openducktor/contracts` does not include them, because the clients do not use them. `RUNNER_PROTOCOL_VERSION` sets the version of this build, and `SUPPORTED_RUNNER_PROTOCOL_VERSIONS` sets the range that this build can use.

The runner protocol uses the frames of the [host channel](#host-channel): one JSON header, then an optional body after the first line feed. Each end sends requests to the other end. Each request has a numeric `id`, and the other end answers with a `result` frame, `result_part` frames, or an `error` frame, as on the host channel. Each end can send a `cancel` frame. A cancel stops an operation that its schema marks `cancellable` and a relayed client command of `HOST_READ_COMMAND_NAMES`. Other work keeps running.

The first request of a runner is `runner.hello`. It has `runnerId`, `appVersion`, `supportedProtocolVersions` as a `{ min, max }` range, and `optionalCapabilities`. The server refuses each other request before `runner.hello` with `invalid_protocol`.

The server answers with a welcome: `protocolVersion`, the highest version in both ranges, and the `optionalCapabilities` of the server. For remote links, the server checks `runnerId` against the admitted credential. The optional `instanceId` identifies one runner process. The optional `userId` in a hello or invocation can identify only the implicit `solo` owner. It grants no authority. A durable welcome carries `appliedCursor`. The remote runner verifies `serverId`. The runner refuses work until it verifies the welcome.

When the two ranges do not overlap, the server answers with `protocol_mismatch` and closes the link. The message gives both ranges. The next action names the side to update: the side with the older range updates to the OpenDucktor version of the other side.

An `invoke` request has a `command` and `args`:

- The server calls a runner operation of `RUNNER_OPERATIONS` in `packages/contracts/src/runner-operation-schemas.ts`.
- The runner calls a server request of `SERVER_REQUESTS` in the same file.
- `RUNNER_COMMAND_INPUT_SCHEMAS` identifies each command that requires a top-level `runnerId`. The server validates the input and checks nested references against the saved task or session owner before dispatch.
- `SERVER_RUN_RUNNER_COMMANDS` in `packages/contracts/src/runner-command-names.ts` lists the runner commands that the server runs, such as `agent_session_workflow_launch`. The server sends each command in `RELAYED_RUNNER_COMMANDS` to the runner unchanged.
- For each host command without a top-level `runnerId`, `serverCommandRoutes` in `packages/host/src/interface/router/runner-command-routes.ts` specifies when the server must select a runner. TypeScript rejects a missing entry. The command handler validates the arguments at runtime.
- The client `HostCommandInvoke` and the test helper `invokeHostCommand` check the args of a runner command at compile time with `HostCommandInput` in `packages/contracts`. A runner command without its `runnerId` does not compile.

Each operation and each server request has an input schema and a result schema. Each end reads the request frames, the input, and the result of the other end with `readWire`, so it skips a field that it does not know. The runner reads the input of a relayed command in the same way, with its schema in `RUNNER_COMMAND_INPUT_SCHEMAS`. An input with a value that the receiving end does not know, such as a new enum value, fails with a `HostValidationError` that names the operation or the command and tells the user to update. The host channel between a client and the server keeps its strict input schemas. A failed operation sends its typed host error as `hostErrorTag`, `hostErrorClass`, and `hostErrorFields`. The calling end makes the same error class again from these fields. An error of a class that it does not know, a refusal, and a lost link become `RunnerOperationError`, which keeps the error response of the other end. A remote port wraps a failure of another error type in a `HostOperationError` that keeps the failure as its cause, so a client gets the error response of the runner unchanged.

An operation can have an event schema, such as the progress steps of a worktree start. The caller asks for the events with `events: true` in its `invoke` request. Without it, the operation runs without events. The other end sends each event as an `operation_event` frame with the request `id` in the header and the event as the JSON body. The transport keeps the frame order, so each event arrives before the answer of its request. The caller reads each event with the event schema and `readWire`. It skips an event of a kind that it does not know, and an event that it cannot read fails the request.

A worktree preparation, such as `worktreeStart.prepareTask`, sends its outcome as a `prepared` or `failed` event, so its caller always asks for the events. The operation is `cancellable`. A cancel before the outcome interrupts the preparation, and the runner rolls back what the preparation created. The runner stop interrupts each preparation without an outcome in the same way, before it stops the terminals. The operation continues after the outcome until each worktree action that continues in its terminal has its result.

A hold keeps a resource of the runner for the life of its call. `worktreeGate.hold` holds worktree gates. `runtimeAdmission.hold` holds a runtime admission. `runtimeHost.holdSettingsChange` holds the reservation of a runtime settings change. A hold is `cancellable`. It sends an event when the runner holds the resource. The server ends a hold with a cancel. A closed link also ends each hold, so the runner keeps no resource for a server that is gone. A runtime lifecycle action that cancels a held admission sends `cancelled` with the error of the cancel, and waits until the server stops its work and cancels the call. During a held settings change, the server calls `runtimeHost.checkSettingsChange` and `runtimeHost.applySettingsChange` with the `changeId` of the `reserved` event, so it can write its settings between the check and the apply.

A runner holds a resource of the server in the same way. `admission.processStartHold` counts a process start of a workspace on the server. The server sends `admitted` when it counts the start. The runner cancels the call when the start ends. A closed link also ends the call. Then the server no longer counts the start.

The server decides the role policy of each workflow session. `live.startSession`, `live.forkSession`, and `live.resumeSession` send it in `rolePolicy`. The runner binds it to the session that the control starts or resumes. A failed resume gets its previous policy back. A resume with a null `rolePolicy` keeps the policy that the session has.

The runner sends the host events of its sessions, terminals, and browser in `host_event` frames, with the envelope as the body. The server checks the link and resource owner before it publishes an event to clients. It skips events that it cannot read. The runner sends the live changes of one adapter batch between a `host_event_batch` frame with `boundary: "start"` and one with `boundary: "end"`. These frames have no body. A batch that starts while another batch is open joins it. The batch frames are not session facts, so the journal cursors do not count them.

### Session facts and recovery

With `journal.durable.v1`, the runner commits each fact to its [journal](host-database.md#runner-registration-and-replay) before sending a `journal_frame` with its cursor. Cursors start at 1 and continue across restarts. On reconnect the runner sends only facts after the server's committed cursor. A `journal_ack` releases the committed prefix. A duplicate cursor has no second effect. A gap, unreadable fact or failed commit stops progress at that cursor. Restore the matching stores or update the peers before you reconnect.

Running agents and terminals can continue while the server is unreachable. The server holds queued work until replay, checkout checks, live snapshots and attachment verification finish. It checks active turns, pending input and saved receipts before it releases the next message. It does not infer a successful send from a closed connection. A queue with uncertain delivery waits for evidence or a user decision.

A journal fault puts the runner back in `recovering` and shows the cause. The server stops forwarding live events and holds new work for that connection. It then closes the link of a remote runner. If the runner finds the fault, such as a missing fact, it sends a `journal_fault` frame with the `message` and closes the link itself. The runner reconnects and replays from the committed cursor. The runner list keeps the cause in `reason`, also while the runner is `offline`, until the runner is `online` again. An embedded runner has no reconnect. Its host starts and keeps saved data readable, but refuses runner work. Correct the cause, then restart OpenDucktor to replay the facts. Internal recovery can use the runner's history to verify a receipt. User history, automatic resumes and dependent workflow operations wait for the runner to come online.

A runner does not send the live events of an outage again. The first live snapshot of each workspace on a new link recovers them on the server. `outage-recovery.ts` joins three sources: the replayed facts tell which messages the runtimes accepted and which turns ended, the native history has their texts, and the snapshot has the state of each session. The server reads the history only for the sessions that a subagent run or an agent send waits for.

- A subagent run gets its result or its question, and a wait for a sent message gets its reply.
- Each new request, and each session whose turn ended, sends one notification. For a completed turn, the server reads the final message with `runtimeQuery.loadSessionHistory` and its `messageId`, so the rest of the history does not cross the link. The first snapshot that the server gets of a runner is old state, so it sends none.
- An awaited turn that ended without a saved turn end, such as after a runner restart, fails with a message that says so.
- Clients get the snapshot and read the history. They do not get the recovered changes.

With `live.side_chat_start_id.v1`, a side chat keeps the ID selected before the start. Recovery compares provisional starts with saved roots. For a first child message it checks the accepted native message, inherited context boundary and digest against the saved child before it accepts a receipt. A failure preserves the queue and replay evidence.

Older version 1 links without durable replay have only a link-local counter. Their acceptance facts omit `submissionId`. Compatible reads remain available. The server and runner each refuse session starts, sends and other operations that require durable replay if the peer lacks this capability. Update the older peer to enable these operations.

#### Continue subagent runs after a server restart

A new server has no runs in memory. Before it recovers a workspace for the first time, `subagent-recovery.ts` reads the saved subagents whose result no saved parent turn has. It waits until each fact of the snapshot is saved. It ignores archived subagents and subagents of closed tasks.

- A run with no saved end becomes live again. It follows the snapshot and the missed changes as other runs do. The saved end of its last turn replaces the fact when an earlier server already applied that fact.
- A run that ended before the stop gives its result to the parent if the parent has no later turn. After a later turn or a user stop of the parent, the user can resend the result.
- The earlier server can stop before it saves a receipt. The server reads the history of the parent, which shows each notice and each wait result that the parent read. It does not send them again. A running turn can still have to read an earlier notice, so the server sends these results and questions only between two turns.
- If the history of the parent is not readable, the server sends nothing for its subagents and reports the cause.

### Binary streams

With `streams.v1`, `runner.stream` binds a stream ID and purpose to one invocation. An `open` must match the request. Each direction has its own `credit` in bytes. Only `data` has a binary payload. `end` closes a direction. `reset` cancels the stream. A lost link releases all streams.

A link admits up to 32 file transfers and 32 terminal streams. A further file transfer waits for a free slot. It leaves the queue when its caller cancels it, and it fails when the link closes.

A `data` frame carries at most 64 KiB. A terminal stream has a 64 KiB receive window. The file transfers of a link share a 512 KiB window: each one gets an equal share, and at least 64 KiB. The receiver grants more credit when its reader takes a chunk, so a stalled reader holds at most one window of unread data. A larger window makes a transfer faster on a link with a long round trip, but a slow link queues that data in front of terminal and session data.

The sender gives each ready writer one chunk per turn and reserves send capacity for terminal traffic. File reads and attachment transfers use this link. The runner validates the resource and keeps the existing path and size limits.

### Capability checks

The server uses `checkout.manage.v1` for new checkout operations, `placement.inspect.v1` to inspect pending placement, `usage.window.v1` for common report windows and `usage.all_time.v1` for a `usage.read` without a start date. Check both ends before using a new operation or field.

The client and the runner negotiate `usage.sources.v1` with the server separately. The server relays `usage_sources_list` to the specified runner. The reply contains source IDs, runtime kinds and profile names. History paths stay on the runner.

The client and the runner negotiate `runner.resources.v1` with the server separately too. The server relays `runner_resources_read`, and its [alert observer](processes.md#reads-and-notifications) uses the same relay.

With `usage.histories.v1`, the server can request `usage.histories` and send `excludeSourceIds` with `usage.read` to [count shared histories once](usage.md#data-flow).

The runner advertises `git.file_patch.v1` for `git_get_file_patch`. The server checks this capability before it forwards the command.

The runner advertises `filesystem.media_stream.v1` for [media streams](#media-streams). The server checks this capability before it forwards a read with `mediaPreview: true`.

The runner advertises `session.worktree_leftover.v1` for `sessionWorktree.readLeftover`. Without it, the server cannot archive a session with the removal of a folder that Git dropped. The user can still archive it and keep the folder.

The runner advertises `session.folders.v1` for the session folders of [No project](#no-project). Without it, the server refuses each No project operation on this runner, and the user must update OpenDucktor there. A read over all runners, such as a session search, leaves this runner out for No project.

The runner advertises `git.branch_included.v1` for `git.isBranchIncluded`. Without it, the pull request sync keeps the worktree and branch of each session and task that it closes after a merge.

The runner advertises `git.branch_update.v1` for `git.updateTargetBranch`. Without it, the server gives a `failed` result for that checkout and asks the user to update OpenDucktor on that machine.

The host advertises `task.restore_worktree.v1` for `task_worktree_recovery_required`, `task_worktree_restore_options`, and `task_worktree_restore`. The host checks a saved session directory against the task path on the runner. For a new role, it checks the saved root sessions of the task. The runner advertises `worktree.restore_task.v1` for `git.listBranches` with a remote and `worktreeStart.prepareTask` with `restoreFrom`. See [Restore a missing worktree](task-workflow-actions.md#restore-a-missing-worktree).

The runner advertises `worktree.fetch_target.v1` for target-verified remote fetches on `worktreeStart.inspectTask`, `worktreeStart.inspectWorkspaceRepository`, and `worktreeStart.restoreWorkspace`. Without it, the server refuses new worktrees and restores that target a remote branch or `@{upstream}`, and asks the user to update the runner. Local targets, existing worktrees, existing branches, and pinned commits stay usable.

The runner advertises `task_git.update_merge_target.v1` for `taskGit.updateMergeTarget`, `taskGit.undoOutdatedMerge`, and `localTargetBranch` in the request of `git.mergeBranch`. Without it, the server refuses a direct merge into a target branch that has a remote, and asks the user to update the runner. Direct merges into a local target stay usable, and the server omits `localTargetBranch`.

The runner advertises `live.side_chats.v1` for `live.sideChatFork` and active fork targets. The server sends these requests only after it accepts the capability.

The server advertises its subagent API with `session.subagents.v1`. The client and server also check `live.subagents.v2` on the selected runner. Version 2 requires [explicit effort selection](external-mcp.md#subagent-tools) in the managed MCP tools. With this capability, the runner can verify a parent or handoff source, enforce a delegated activation, and return its permission binding. Only the server can identify an automatic notice. Without this capability, the server omits the subagent tools from workflow prompts, launch policies, and `session.policyRead` replies.

The server and each runner advertise `session.draft_tools.v1` independently. The client shows the session panels of a draft only when both support it. The runner sends `draft: true` in `owner.read` when it checks the owner of a browser tab of a draft.

The runner advertises `models.server_choices.v1` when it reads its model choices from the server with `settings.disabledModelsRead`. It applies them to its catalogs and checks them again at launch. Such a runner also accepts `agent_runtime_preview_models` without `repoPath` and then reads the models in its home folder. A runner without this capability applies only the list that it saved before, so the server also removes the models that its own choices turn off from the catalogs and the previews of that runner. It checks the model of a text generation before it sends the request. A runner that is connected to an older server applies its saved list, because that server keeps no choices.

`RUNNER_PROTOCOL_VERSION` changes only for a breaking change. The runner protocol uses the [change rules](remote-protocol-versioning.md#change-rules) and the tolerant reads of the remote protocol, as [ADR 0015](adr/0015-split-the-host-into-a-server-and-runners.md) defines. A new runner operation or server request needs an optional capability, because an older end answers it with `function_unavailable`.

The server calls `sessionImport.dispose` when an import ends only if `sessionImport.inspect` returned `canDispose: true`. The runner releases the inspected source if the server did not attach it. An attachment releases its own source.

### No project

[ADR 0016](adr/0016-run-sessions-without-a-repository-in-no-project.md) defines No project. The client finds it with the reserved workspace ID `openducktor-no-project`. The workspace list contains it only after its first use. Before that, `workspace_get_repo_config` returns its default settings, and `workspace_select` creates it.

With `workspace.no_project.v1`, the host accepts the launch location `session_folder` without a target branch. `agent_runtime_load_catalog` can omit `workingDirectory` for this workspace, because a draft has no folder. `workspace_session_archive_preview` can return `archivedWith`, and `workspace_session_archive` accepts `removeSessionFolder` with the path that the user confirmed.

For a client without the capability, the host removes No project from workspace lists, settings, the session directory, process lists, events, and notifications. The host leaves its sessions out of a session search before it makes the page, the total, and the cursor. If No project is selected on the host, the first other workspace is active for this client. A workspace order from this client keeps the position of No project. The host refuses each command of this client whose input names the No project workspace ID, with `function_unavailable`.

The server calls `sessionFolders.create`, `recreate`, `discardEmpty`, and `remove` on the runner. `sessionFolders.findInside` tells which directories are in the session folders, so a repository setup and the list of existing worktrees leave them out. `create` and `recreate` refuse a data folder in a Git repository. Each operation accepts only a direct child of the session folder root. The runner refuses a repository checkout, a worktree folder, or a worktree of a repository session below this root, because the removal of a session folder would delete it.

### Move a task or chat

The optional capability `runner.transfer.v1` enables `runner_transfer_review`, `runner_transfer_start`, `runner_transfer_control` and `runner_transfers_read`. Subscribe to `openducktor://runner-transfers-updated` before the baseline read. Each snapshot replaces the moves of one workspace. Discard older revisions and get a new baseline after a reconnect.

Each model in `runner_transfer_review` can include `selectedModelName` from the destination profile catalog. Use the name for display. Keep the provider and model IDs in the selection. If the server omits the name, use the model ID.

Both runners need this capability, `streams.v1` and `journal.durable.v1`. The server compares the review key at confirmation. It relays the Git pack, native exports and referenced files through the two outbound links. Each stream has a move ID, owner, side, direction and item. The server compares both byte counts and digests before it accepts the item. The [database decision](host-database.md#runner-transfers) determines which runner must clean up.

The target must have the Git LFS objects for the transferred commits, index and working files in its local LFS store. The runner checks each object's size and SHA-256 digest. The move keeps unchanged submodule references if the target has the submodule commits. Resolve submodule changes and index conflicts before you move the task.

The runner checks tracked files marked `assume-unchanged` or `skip-worktree` for local edits before it copies or removes the worktree. It treats an absent `skip-worktree` file as unchanged. Clear these flags on submodules and on files inside initialized submodules before the move. If you used `git add -N`, stage or unstage the listed paths before you retry the move.

A file can replace a directory, and a directory can replace a file. If unrelated files from target setup prevent the runner from removing a directory, the move stops. Check the target copy paths and setup actions before you retry.

During a move, `odt_start_subagent` returns a `started` receipt with status `starting`, even in `wait` mode. This lets the parent finish its turn. The server holds the child launch until the move ends. A retry with the same `clientRequestId` and input returns the same run. The server starts the child on the confirmed runner and sends the result to the parent.

A No project session moves with `transfer.captureFolder` and `transfer.prepareFolder`. The `folder` item is one tar stream with all files. The source compares the fingerprint of its files again in `transfer.ready`, so a change during the move stops it. When the review keeps the source folder for another active session, `keepsFolder` is true, and no later cleanup removes the folder. Otherwise the source returns `requiresRemoval` with `folder: true` after the commit. The server answers `remove`, or `keep` if an active session uses the folder since the review. The review describes both folders in `folder`, and its `worktree` is null.

The first question of a held side chat uses the target attachment paths only after the move succeeds. If the move fails, the question keeps its source paths.

The optional `itemId` of `runner_transfer_control` selects one active item for `stop`. Without it, the command stops all active work. A snapshot can include `childSessionIds` so that side chats show the phase of the root move.

When the server supports transfers, the client includes `gitChatOwner` on Git changes from a saved chat. The server verifies the workspace, session, runner and directory before it removes this field and forwards the command. This lets unrelated work continue in shared folders.

A transcript can use the optional `screenshot` field of `local_image_read` to resolve the original generated name in the workspace screenshot folder of the current runner. The server sends only `runnerId` and `path` to a runner without `runner.transfer.v1`.

## Reply size and compact reads

Git lists keep the file type and line counts for each changed file. When the patch exceeds 512 KiB or 5,000 lines, or the group has used its 8 MiB text budget, `diff` is empty and `deferredPatch` gives the byte count and hash of the complete patch. The client sends the file path, checkout, directory, scope and comparison reference to `git_get_file_patch`. For an untracked file or a rename it also sends `untracked` or `originalPath`. The command returns `diff`, `hash` and `truncated`. A preview stops at a complete line within 1 MiB and 20,000 patch lines. A hash mismatch makes the client refresh the list.

The file lists in `git_get_worktree_status`, `git_get_local_changes` and `git_change_selection` use the result parts of the channel with no total limit on the file records. These commands limit patch text at the source.

For other commands, a remote host refuses a command reply that is larger than 32 MiB, `REMOTE_MAX_REPLY_BYTES`, with `reply_too_large`. A refused reply to a read fails only that read with `RemoteReplyTooLargeError`, which has the code `consumer_overflow`. A refused reply to a mutation fails with `outcome_unknown`, because the host ran the mutation. The connection stays connected, and the client sends neither command again. Reconnect recovery treats this error as an error of its read, not as a lost connection, so the read's view shows it. This does not apply to the recovery steps that must finish before the connection is ready, such as the live session attach and the task stream setup. An oversized reply in one of these steps still fails the connection attempt. The local web runner has no reply limit. File reads over HTTP keep the 32 MiB client limit.

Session history grows with each tool call, so remote clients ask for compact history. With `toolDetails: "on_demand"`, `agent_runtime_load_session_history` cuts each string longer than 1024 characters in the `input`, `metadata`, `output`, and `resultContent` of a completed or failed tool part to its first 1024 characters. The host sets `detailsOmitted` on each part that it cut. Its `input` flag says that the host cut `input`. Its `output` flag says that the host cut `output`, `resultContent`, or `metadata`. A client shows a loader only where it shows a cut detail, such as the tool details panel of the desktop or an Input or Output box of the mobile app. Most row summaries read only the first characters, so they do not change. A summary that shows the `message` or `result` field of a JSON output longer than 1024 characters shows the start of the raw output instead. The full output shows when the user opens the details of the row.

The host keeps these parts and fields whole:

- Running and pending tool parts, because live events still update them.
- Tool types `question`, `todo`, and `file_edit`, because their rows read all their data.
- The outputs of `odt_search_tasks`, `odt_create_task`, `odt_update_task`, and `odt_set_task_artifact`, because their rows parse these outputs.
- `error`, `preview`, `title`, file diffs, file content, and computer use data.

When the user opens a cut detail, the client reads the full part with `agent_runtime_load_session_tool_part`. Its input is the policy-bound session reference with `partId` and `callId`. The host gives both IDs to the history read of the runtime and returns the matching part. Codex 0.163.0 or later reads only the item of the part from a paginated thread that is not a fork. Each other read loads the full history. A part that is no longer in the history fails with `invalid_input`.

The remote client asks for compact history. It adds `toolDetails` to each history read, because every host of protocol version 24 has `history.tool_details.v1`. A local client never sends `toolDetails`.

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
On each request the server asks the same runner to check file access again. For a `GET`, that runner checks the revision of the open file before it sends the requested bytes through a `media` stream on its runner link.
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
Remote desktop and web connections keep drafts in memory for that connection. They set `saveDraftsOnDispose: false` for this storage, so disposal does not wait for draft attachment uploads. Before the transport closes, disposal sends `workspace_session_draft_release` for each draft that has terminals or web pages. For a draft that starts, the host first waits for the result of the start. A client that crashes or loses its network cannot send it, and those terminals then run until the host stops. Local desktop and browser drafts keep raw bytes in IndexedDB. Mobile keeps private device files. Each saved attachment belongs to one server, draft and file ID. The client checks the selected runner and model before it stages the bytes for Send, Steer or Queue. The queue keeps its own copy on that runner. Changing runners does not copy an old machine path to the new runner.
The mobile app stores the drafts of each saved host on the device, in a separate store for that host. Drafts keep the size limits and the 7-day expiry of desktop local drafts and survive app restart, host switch, and connection loss. The app saves the drafts when it goes to the background and before a host switch. Its connection sets `saveDraftsOnDispose: false`, so a removed host or discarded drafts upload no attachment. Removing a saved host deletes its draft files and store. See [the mobile app](../apps/mobile/README.md#host-connections).
Electron and the browser use the same module through `createRemoteShellBridge`.
The portable entry point uses no React, DOM, Node API, browser cookie bootstrap, or runtime SDK.
A native adapter can supply streaming HTTP, such as `expo/fetch`, and its platform WebSocket factory for the host channel and terminals.
The native app must supply redirect rejection, normal certificate validation, cancellation, and binary socket frames.
A standard JavaScript socket factory alone does not prove native redirect rejection.
The mobile app in `apps/mobile` supplies these guarantees through its own native HTTP module and the platform WebSocket. [ADR 0012](adr/0012-build-the-mobile-client-as-an-expo-shell-over-frontend-core.md) records the decision.

Subscribe to state, host events, and notifications before `connect()`.
On a mobile reconnect, the device can read saved access while it discovers the host. It checks the current host identity and protocol before it sends the credential.
With `host.channel_open.v1`, a returning client can send one URL-encoded `events.open` request in the `events` query parameter of the channel upgrade. The request contains only the frame type, request ID, method and replay cursors. The host checks admission and the negotiated capability before it starts replay. It sends the same result and notifications as for a separate frame. The client sends the frame separately on a first connection or without this capability.
The connection reports `connected` after compatible admission, host replay completion, notification attachment, and application synchronization.
The synchronizer receives the generation, AbortSignal, current descriptor, previous host instance ID, and host replay gap information.
Restore selected task streams and live or terminal attachments before current-state reads.
When the host sends `snapshot_required`, the task stream cancels the reads that the new snapshot replaces. An older read can wait for the same connection that needs the snapshot.
Await owned task `ready` promises only after state application has acknowledged the captured replay boundary or its replacement snapshot boundary.
Later live events do not extend that barrier.
The remote host connection uses the task and live-session state owners, the notification replay relay, and the active TanStack Query reads of its own client connection.
Recovery does not refetch reads that set `meta: { skipHostRecovery: true }`, such as resource reads and the remote access state of this device.
After a failed first attempt, the first successful admission also recovers mounted state owners, even when no previous host instance ID exists. Fresh bootstrap reads keep their initial path so they do not wait on their own connection barrier.
Reconnect listeners return the recovery promises that must finish before remote work unlocks.
On a warm mobile return with complete host replay and no terminal recovery, the runtime status owner reads its baseline in parallel with task recovery. Other connections restore the task and terminal owners first. Its Query observer does not fetch on its own.
The [runtime catalog refresh](tanstack-query-cache-strategy.md) can continue after mobile admission. It does not replace the runtime status check.
Recovery waits for the latest baseline if a host event replaces the read. An offline runner loses its live state and waits for recovery. Other baseline errors fail the connection.
Autopilot returns its held-outcome read and application.
Selected terminal owners join synchronization through `subscribeRecovery` before current-state reads.
They wait for the attachment snapshot and consumption through its output boundary or an explicit lost-terminal result. They defer only the unavailable runner's attachments until it comes online.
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
The first loss of a live connection waits 125 to 250 ms. A failed initial connection waits 500 ms. Later failures use a random delay between 75% and 100% of the current limit.
On mobile the limit stays at 2 seconds for four extra attempts. A VPN can restore the route without a network change event. The limit then increases to 4, 8 and 15 seconds.
A manual retry, reactivation or 30 seconds of stable operation resets the delay.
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
A command in `HOST_READ_COMMAND_NAMES` only reads host state. After a lost reply, the client waits up to 30 seconds for the reconnect and sends the read again. Only time spent waiting for an active reconnect counts toward this limit. A host that ends an admission closes its channel, so a refused read also follows the reconnect.
A read sent while the client reconnects by itself waits until it connects, after the recovery barrier. A read of the barrier runs at once.
A result that does not match the command schema reports `invalid_protocol` and keeps the connection.
The mobile client requests `host.channel_probe.v1`. On return, `confirmEventStream()` waits for the reply to its own probe. On an idle channel, the limit is three times the last successful probe duration, with a minimum of 350 ms and a maximum of 700 ms. Before the first probe, the client uses the time from channel setup to the first frame. A pending request extends the limit to 1.5 seconds. A timeout starts a new attempt immediately. An unrelated frame cannot confirm a return.
If the channel receives no frame for 1 second after a request, the client checks the channel once. The probe allows 5 seconds for a reply. A successful probe leaves the original request in progress.
A probe can queue behind a large upload or a part of a large reply. When the client negotiates probes, the host sends the first byte of a multipart reply in a separate `result_part` frame. The client can then detect the transfer before it receives a full block. The client uses the normal channel silence limit for a request of at least 256 KiB. If the short probe timer expires during an upload of this size or a multipart reply, the client gives the probe the rest of the same limit.
Without the capability, the client checks for a frame by the next heartbeat after a pause.
