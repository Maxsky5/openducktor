# MCP runtime security

This document defines the allowed transport and threat model for `@openducktor/mcp` version 1.

## Allowed transport

Use MCP `stdio` only. `packages/mcp-server/src/connect-server.ts` uses `StdioServerTransport`.

The only other transport is the `/mcp` connection of the MCP host bridge. It carries the same stdio messages between a local process and its MCP server in the runner, on `127.0.0.1` and with the bridge token. `packages/mcp-server/src/relay-transport.ts` reads it. External MCP clients have no need for it and do not use it. This is a practice and not a block: each local process with the bridge token can open the connection.

Do not expose MCP on `streamable-http`, SSE, WebSocket, Lambda or a reverse proxy. The [runner WebSocket](remote-host-protocol.md#runner-registration) carries typed operations between trusted processes. It cannot accept a direct MCP client.

## Threat model

- An external client starts the MCP server as a child process. A trusted local OpenDucktor runtime starts the MCP relay as a child process, and the runner runs the MCP server. On a platform without a relay, the runtime starts the MCP server.
- The transport of each client is process-local stdio. The relay copies it to one connection to `/mcp` on the MCP host bridge. The relay accepts only a loopback address and never uses a proxy. No part of this transport can accept an Internet connection.
- External network headers such as `x-forwarded-for` do not take part in version 1 access decisions.

## Browser tool callers

Managed sessions get the `odt_browser_*` tools. The MCP server sends the runtime session ID of each browser call to the host bridge. [External MCP](external-mcp.md#browser-tools) lists the source of this ID for each runtime.

- The bridge trusts this ID as it trusts `workspaceId`, because only a process with the bridge token can call the bridge.
- The host resolves the ID only to a task or an active Workspace Session of the same workspace and runtime kind.
- Agent tools open no network endpoint and give no CDP access.

## Runner and server

The runner of a machine serves the MCP host bridge. The server owns the tasks, the workflows, and the saved owners of the sessions. [External MCP](external-mcp.md#runner-and-server) lists where each tool runs.

- The bridge listens only on `127.0.0.1`, on an ephemeral port.
- Each `/invoke` request and each `/mcp` connection needs the bridge token header. The bridge answers 401 to a request without a token and 403 to a wrong token.
- The relay sends the variables of the connection when it connects: `ODT_WORKSPACE_ID`, `ODT_FORBID_WORKSPACE_ID_INPUT`, `ODT_ALLOWED_TOOLS`, `ODT_RUNTIME_KIND`, `ODT_RUNTIME_SESSION_ID`, `ODT_RUNTIME_CALLER_BINDING_ID`, and `ODT_MCP_SERVER_MODE`. They fix the bound workspace, the list of tools, and the runtime of the connection, and the calling session of Claude and Antigravity. No later message can change these values. Codex and OpenCode name the calling session in the `_meta` of each call. `odt_list_sessions` accepts the ID of another workspace on a bound connection, as in a server process.
- The runner checks the body limits of a request before it forwards the call. This includes each call of a `/mcp` connection.
- The runner reads and parses each message of a `/mcp` connection before the body limits apply. A message can have up to 64 MiB. A longer message ends the connection. The runner starts no tool call while 100 calls of the connection are open or while the process does not read its answers. The later calls wait. When the waiting calls and the unread answers have more than 64 MiB, the runner reads no more messages.
- The runner sends a forwarded call with the `mcp.toolInvoke` server request and reads a saved owner with `owner.read`. Only the runner link carries these requests. No client host command reaches them.
- The agent environment gets only `ODT_HOST_URL` and `ODT_HOST_TOKEN` of the bridge. It receives no registration token, runner credential, server credential or headless encryption key. Only the intended runtime receives its profile secrets.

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

## Session tool callers

The [session tools](external-mcp.md#session-tools) can use a session link to read or message a session in another workspace. Only the direct parent can send a message to its OpenDucktor subagent. Other session messages have no task lock.

- The server resolves the saved target in the workspace that its Session Link names. Native history, files, live state and messages use that target's runner, even when the caller uses another runner. A link loss does not change ownership.
- A send names the calling root session as its sender. The server resolves the caller chain of the runner as it does for task tools.
- The target acts with its own role and permissions. A read-only agent can ask a Builder to change code, and the Builder decides with its own permissions.
- Except for delegated targets, any agent can send a message to a write-capable session with `odt_send_session_message`, and that session acts with its own permissions. Prompt guidance is the only guard, so text that an agent reads, such as a web page, can cause such a message.
- A session cannot send to itself, so a message cannot start turns without end.
- Prompt guidance is the only limit on agents that message each other in a loop.

## Electron DevTools endpoint

The Electron app connects the bundled DevTools frontend of each browser tab through a WebSocket endpoint. It is the only network endpoint of the browser feature in Electron.

- It listens only on `127.0.0.1`, on an ephemeral port.
- Its path requires a random secret that Electron main creates at each start. No agent, MCP process, or bridge client receives the secret. Only the DevTools frontend URL of a browser tab holds it.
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

- The root `package.json` override must resolve `hono` to `>=4.12.7`.
- CI applies the Hono policy through the single-request `bun run deps:audit` step in `bun run deps:check`. It rejects GHSA-`xh87-mx6m-69f3` or GHSA-`v8w9-8mx6-g223`.

## Add a network transport

Before you add a network transport:

1. Review authentication, authorization, and proxy trust.
2. Review advisories for every transport dependency and code path.
3. Add integration tests that prove spoofed client IP headers cannot bypass authentication.
4. Update this file and [dependency hygiene](dependency-hygiene.md) in the same change.
