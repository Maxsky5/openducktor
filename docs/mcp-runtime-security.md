# MCP runtime security

This document defines the allowed transports and the threat model of the OpenDucktor MCP servers.

## Allowed transports

| Client | Transport |
|---|---|
| External client | MCP `stdio` only. `packages/mcp-server/src/connect-server.ts` uses `StdioServerTransport`. |
| Agent session that OpenDucktor starts | MCP Streamable HTTP, only on `127.0.0.1` and only with the bridge token. The MCP host bridge serves it on `/mcp`. |

Do not expose an MCP endpoint on another address, through a reverse proxy, or without the bridge token. Do not add another transport, such as WebSocket or Lambda. The [runner WebSocket](remote-host-protocol.md#runner-registration) carries typed operations between trusted processes. It cannot accept a direct MCP client.

Each embedded or standalone runner serves `/mcp` only to the runtimes on its own machine. A headless server has no bridge and no MCP endpoint, also when runners on other machines connect to it.

## Threat model

- An external client starts `@openducktor/mcp` as a child process. Its transport is process-local stdio and cannot accept an Internet connection.
- The runner runs the MCP servers of the agent sessions. Each runtime connects to `/mcp` of the MCP host bridge. The bridge listens only on `127.0.0.1`, so another machine cannot connect.
- A web page in a browser of the machine can send requests to `127.0.0.1`. `/mcp` refuses each request with an `Origin` header, and each request whose `Host` header is not `127.0.0.1` with the port of the bridge. The second check stops DNS rebinding.
- A local process with the bridge token can name any session. The headers of a request are not a border between processes of the same user.
- External network headers such as `x-forwarded-for` do not take part in access decisions.

## MCP endpoint of agent sessions

`packages/host/src/adapters/mcp/mcp-http-endpoint.ts` serves `POST /mcp` with the transport of the MCP SDK.

- Each request gets its own MCP server, and the endpoint gives no MCP session ID. The host keeps nothing for a session, so there is no state to steal, to guess, or to free.
- The headers of a request select the server: `x-openducktor-app-token` holds the bridge token, and the `x-odt-*` headers hold the workspace, the allowed tools, the runtime, and the calling session of Claude and Antigravity. The runtime takes them from the settings of the session. No message can change them. Codex and OpenCode name the calling session in the `_meta` of each call.
- A message can have up to 64 MiB. The body limits of `/invoke` apply to each tool call after that.
- When a runtime closes the request of a call, the runner stops the work of the call.

The token must never be in a URL, on a command line, or in a log:

- Claude gets the servers in its `initialize` request, which goes through the standard input. OpenDucktor needs Claude Code 2.1.332 or later for it. Never deliver the servers on the command line.
- Codex, OpenCode, and Antigravity get the headers in a request on their private connection. Antigravity saves the MCP servers of a session, with their headers, in its conversation database. It did the same with the environment of an MCP process. The token changes at each host start.

### Proxies

A runtime can send requests for `127.0.0.1` to the proxy of the user. The request then fails, and the proxy sees the token. OpenDucktor adds the bridge to the `NO_PROXY` list of each runtime that needs it:

| Runtime | Rule |
|---|---|
| Claude | `NO_PROXY` and `no_proxy` in the settings of the session, with the port of the bridge. They apply after the settings of the user. |
| Codex | `NO_PROXY` of the process, with 127.0.0.1 and no port, because Codex reads no port. The commands of the agent see it too, unless `shell_environment_policy` in the `config.toml` of the user sets another list. Do not override that policy. |
| OpenCode | `NO_PROXY` of the process, with the port of the bridge. OpenCode 2.6 adds its own entry for `127.0.0.1`. |
| Antigravity | None. It never uses a proxy for a loopback address. |

Two rare cases stay open, because another list replaces ours:

- Managed Claude settings that set both `NO_PROXY` and `no_proxy` without 127.0.0.1.
- A `.env` file in the Codex home that sets `NO_PROXY` without 127.0.0.1. OpenDucktor does not read this file.

A proxy of the user then gets the MCP requests with the bridge token. The token is valid only on this machine and only until the host stops. A proxy on another machine cannot reach the bridge, so the OpenDucktor tools do not connect. A proxy on this machine can forward the requests, so the session works.

Test this again with a recording proxy after a change of a runtime adapter.

## Browser tool callers

Managed sessions get the `odt_browser_*` tools. The MCP server sends the runtime session ID of each browser call to the host bridge. [External MCP](external-mcp.md#browser-tools) lists the source of this ID for each runtime.

- The bridge trusts this ID as it trusts `workspaceId`, because only a process with the bridge token can call the bridge.
- The host resolves the ID only to a task or an active Workspace Session of the same workspace and runtime kind.
- A standalone runner remembers the verified browser owner of each live caller chain in memory. During a temporary server outage, only that same unique live chain can use its existing tabs. The browser checks the owner and sharing state on each call. A session removal, loss of access, or a new connection ends this authorization.
- Agent tools open no network endpoint and give no CDP access.

## Runner and server

The runner of a machine serves the MCP host bridge. The server owns the tasks, the workflows, and the saved owners of the sessions. [External MCP](external-mcp.md#runner-and-server) lists where each tool runs.

- The bridge listens only on `127.0.0.1`, on an ephemeral port.
- Each `/invoke` request and each `/mcp` request needs the bridge token header. The bridge answers 401 to a request without a token and 403 to a wrong token.
- The runner checks the body limits of a request before it forwards the call.
- The runner sends a forwarded call with the `mcp.toolInvoke` server request and reads a saved owner with `owner.read`. Only the runner link carries these requests. No client host command reaches them.
- A runtime gets the address and the token of the bridge only in the settings of its MCP servers. The environment of an agent has neither of them. A runtime receives no registration token, runner credential, server credential or headless encryption key. Only the intended runtime receives its profile secrets.

The server checks a caller chain of a runner as follows:

- The server checks the hello against the embedded identity or the runner credential. It uses this authenticated link for the caller ID.
- Workspace calls require a binding on the calling runner. The body must match the workspace of the request. `odt_list_sessions` can also name another workspace. The server verifies the saved caller in its startup workspace before it lists that target.
- Sessions can exchange messages with sessions of other workspaces and other runners. The Session Link in a tool input names its own workspace, which can have no checkout on the calling runner. The server reads and messages the target on the runner of the target.
- The server reads owners by runtime kind, session IDs, and runner. A runner cannot claim a session that another runner saved.
- The server cannot check the live parent links and the caller bindings, because they are live state of the runner. A runner speaks for its own sessions only.
- Tool input never names the caller. The runner sends the caller beside the body, and the strict tool schemas refuse a `caller` field in the body.
- The native caller of a caller chain must use the runtime kind of the chain.
- The runner sends a caller that it could not read or resolve as `rejected`. A rejected caller can only fail.
- The server applies the own-task, role, and Workflow designer checks.

### Runner network access

Registration and reconnection use different bearer proofs. Pairing grants client access only. A paired solo owner can manage runners. Restrict access to the listener and proxy, keep proofs out of URLs and logs, and preserve the configured host, endpoint path and TLS checks. Use [the setup guide](web-runner.md#run-a-solo-server) for HTTP consent and headless key handling.

`remote-work-interface.ts` checks the proof before it admits a runner. Forwarded addresses and a loopback proxy cannot replace authentication. The server checks current registration, workspace membership and saved ownership on each authorized path. Revocation closes affected links. The runner keeps its browser, HTML and file checks. A local shell action needs an embedded runner.

`runner-network.test.ts` covers registration, forwarding headers, revocation and isolation between machines. `remote-work-interface.test.ts` checks invalid and unavailable admission separately.


## Subagent callers

- The runner and server must identify one live managed caller for the [subagent tools](external-mcp.md#subagent-tools). A missing or ambiguous identity fails the call. External MCP clients cannot use these tools.
- A native descendant cannot act for its root. After a handoff, the previous session cannot act for the active session.
- Only the direct parent can inspect a run through the tools, answer an ordinary question, send a follow-up to the child, or stop it. A question reply must match the current run and request occurrence. A private question or approval needs the user.
- The server checks the saved owner on each task, artifact, workflow, and pull request mutation. It denies these operations to delegated sessions and their native descendants. The runner enforces the [OpenDucktor role, read-only and tool limits](runtime-integration-guide.md#delegated-sessions) independently. The selected application controls its own native approvals.

## Routine tool callers

- The runner and server must identify one live managed main session for the [Routine tools](external-mcp.md#routine-tools). A subagent and its descendants cannot change Routines. External MCP clients cannot use these tools.
- Each change needs an approval of the user in OpenDucktor. No permission setting approves it, including a mode that bypasses permissions.
- The MCP bridge of the runner checks the approval, also when a harness skips its own permission step.
- The server trusts the approval that the runner reports, as it does for the Workflow designer tools. A runner can act only for its own sessions.
- A Routine stores no permission setting. A run uses the default permissions of its harness at the time of its start. The approval request and the form show them.

## Session tool callers

The [session tools](external-mcp.md#session-tools) can use a session link to read or message a session in another workspace. Only the direct parent can send a message to its OpenDucktor subagent. Other session messages have no task lock.

- The server resolves the saved target in the workspace that its Session Link names. Native history, files, live state and messages use that target's runner, even when the caller uses another runner. A link loss does not change ownership.
- A send names the calling root session as its sender. The server resolves the caller chain of the runner as it does for task tools.
- The target acts with its own role and permissions. A read-only agent can ask a Builder to change code, and the Builder decides with its own permissions.
- Except for delegated targets, any agent can send a message to a write-capable session with `odt_send_session_message`, and that session acts with its own permissions. Prompt guidance is the only guard, so text that an agent reads, such as a web page, can cause such a message.
- A session cannot send to itself, so a message cannot start turns without end.
- Prompt guidance is the only limit on agents that message each other in a loop.

## Electron DevTools endpoint

The Electron app connects the bundled DevTools frontend of each browser tab through a WebSocket endpoint. This endpoint is separate from the live view socket.

- It listens only on `127.0.0.1`, on an ephemeral port.
- Its path requires a random secret that Electron main creates at each start. No agent, MCP server, or bridge client receives the secret. Only the DevTools frontend URL of a browser tab holds it.
- It accepts a connection only with the origin `devtools://devtools` and only for a live browser tab.
- Each connection is a `devtools` client of the CDP proxy. It reaches only its linked tab and the child targets of that tab. It cannot reach other targets, change the whole browser, or pass certificate errors.
- No engine opens a Chromium remote debugging port, so no other CDP endpoint exists on the machine.

## Web runner preview proxy

A web runner app on the host machine shows user tabs in iframes. Each dev server origin gets one preview proxy, which serves its pages on another port.

- It listens only on `127.0.0.1`, or on `::1` for an app at `[::1]`, on an ephemeral port. A remote client cannot reach it.
- `POST /browser/frame-source` starts it. That route needs the app token header and an `Origin` of `http://localhost`, `http://127.0.0.1`, or `http://[::1]`.
- It forwards only to the one dev server origin that it serves. A dev server origin is `localhost`, a `.localhost` name, an address in `127.0.0.0/8`, or `[::1]`.
- It accepts only `localhost`, `127.0.0.1`, or `[::1]` with its port in the `Host` header. This check stops DNS rebinding, which the `Host` checks of a dev server do not stop.
- It removes `X-Frame-Options` and sets `frame-ancestors` to the app origins, so only the app can frame the pages. Other directives of the page stay.
- It removes the web runner session cookie from each request, so the dev server never gets it. That cookie is `HttpOnly`, so page scripts cannot read it.
- Its pages run on its own origin, so they cannot reach the app origin or the host API.
- It gives a page no access that the page did not have on its own port.

The same route also checks the frame rules of a site outside the host.

- The host sends one `GET` request to the address that the user typed or that a page linked to, and follows its redirects. It reads only the response headers and returns `direct` or `refused`, never the page.
- The request has no cookies and no credentials of the user.
- The iframe of each tab has a sandbox without `allow-top-navigation`, so a framed page cannot navigate the app. A framed page has its own origin, so it cannot reach the app origin or the host API.

## Supply chain

- Follow [dependency hygiene](dependency-hygiene.md#security-checks) for the WebSocket implementation that accepts runner traffic.
- The MCP endpoint uses `webStandardStreamableHttp.js` of the MCP SDK. Do not import `streamableHttp.js`, because it loads `@hono/node-server`. No Hono code runs or ships.
- The root `package.json` override must resolve `hono` to `>=4.12.7`.
- CI applies the Hono policy through the single-request `bun run deps:audit` step in `bun run deps:check`. It rejects GHSA-`xh87-mx6m-69f3` or GHSA-`v8w9-8mx6-g223`.

## Add a network transport

Before you add a network transport:

1. Review authentication, authorization, and proxy trust.
2. Review advisories for every transport dependency and code path.
3. Add integration tests that prove spoofed client IP headers cannot bypass authentication.
4. Update this file and [dependency hygiene](dependency-hygiene.md) in the same change.

## Port forwards

- An admitted client opens a single runner stream through `/runner-stream`. A view accepts the browser input protocol only. It gives no CDP endpoint to the client. A port stream accepts loopback destinations only. The runner resolves `.localhost` names itself.
- The local shell holds the active server connection credentials in memory. It sends them to the work listener in WebSocket subprotocols. Keep credentials, typed text, pictures, clipboard data and forwarded content out of logs.
- The shell listens on `127.0.0.1`. It checks the exact random `.localhost` name and port in `Host`. Each server, runner, workspace and dev server origin has a separate name. The proxy removes shell credentials and rejects redirects to other loopback origins. It accepts a self-signed HTTPS certificate inside the tunnel.
- Leaving a server, revoking the runner or closing the shell removes the forward. A failed request never connects to a dev server on the client computer.
