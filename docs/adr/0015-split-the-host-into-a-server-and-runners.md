---
status: accepted
date: 2026-12-02
---

# Split the host into a server and runners

## Context

Currently one host does all the work on one machine. It owns the SQLite task store, workflows, Autopilot, the runtimes, the worktrees, Git, terminals, the MCP bridge, and live session state.

A desktop or browser client connects to one host at a time through the [remote host protocol](../remote-host-protocol.md). A host change reloads the window.

Users want to run agents of one workspace on several machines, such as a laptop, a VPS, and another PC. Teams want to share tasks and machines.

These facts limit the design:

- Agents need internet access, so OpenDucktor has no offline mode. One central task store is enough.
- Laptops go to sleep. Work on a VPS must continue when the laptop sleeps.
- A server restart must not stop agents that run on other machines.

## Decision

Split the host into two roles.

- The server owns tasks, workflows, Autopilot, users, permissions, shared settings, and notifications. It keeps the single SQLite database of [ADR 0013](0013-use-one-host-database-for-shared-data.md).
- A runner owns the execution on one machine: checkouts, worktrees, Git, runtimes, terminals, processes, files, and live session state. One runner serves many workspaces and runs many runtimes.

```mermaid
flowchart TD
  C["Desktop, web, and mobile clients"] --> S["Server"]
  R1["Runner on a laptop"] -->|"outbound connection"| S
  R2["Runner on a VPS"] -->|"outbound connection"| S
  R1 --> K["Checkouts and worktrees"]
  R1 --> RT["Runtimes, one for each kind and account"]
  RT --> SE["Sessions"]
```

### Deployment

- The desktop app and the web runner contain a server and one runner. A solo user sees no change and needs no login.
- The server also runs headless, with `openducktor server` or a Docker image.
- The embedded runner and the server use the same protocol as a remote runner, over an in-process transport. Every solo user thus runs the remote code path.
- An existing user keeps all data. The existing host becomes the server with its embedded runner, and its database becomes the server database.

### Runners

- A runner keeps working when its connection to the server breaks. Its agents continue.
- A runner keeps a journal of its events. When the connection recovers, the server reads the missed events with cursors.
- A runner opens one outbound connection to its server. A runner machine opens no inbound port.
- A user creates a registration token in the server interface. The runner starts with `openducktor runner --server <url> --token <token>`. The runner belongs to the user who created the token.
- One runner works for one server. One machine can run several runners, for example one for personal work and one for a team.
- Each runner has its own config root, local ports, and runtime config folders.
- The owner makes a runner personal or shares it with the team. The server checks which users can launch sessions on each runner.
- On a shared runner, each user runs agents with their own runtime account, or with a team account that the owner selects. The runner runs one runtime instance for each kind and each account, with its own native config folder.
- Processes on a shared runner run under one system user. OpenDucktor roles and the native runtime settings are the only protection.

### Workspaces and settings

- A runner gets a workspace from an existing folder on its machine, or from a clone of the Git provider repository. Runners do not copy repositories from each other.
- OpenDucktor supports several Git providers, such as GitHub, GitLab, and Azure DevOps.
- Each runner has a root folder for worktrees in its config. The worktree of a task is `<runner root>/<workspace>/<task>`.
- The server keeps the shared settings of a workspace. A runner can override the settings that depend on its machine, such as worktree scripts, `worktreeCopyPaths`, and environment variables.
- A repository can also hold a shared settings file. A runner uses it only after the user trusts that checkout on that runner.
- Settings resolve in this order, from the highest priority: an explicit runner override, an explicit server override, the shared settings file of a trusted checkout, and the OpenDucktor default.

### Session placement

- The user selects the runner at each launch. The default is the current runner of the task.
- Autopilot launches on the current runner of the task.
- When the runner of a task is offline, the task waits for it. The interface shows that the runner is offline.

### Task transfer

A user can move an assigned task or a saved Workspace Session to another online runner with a checkout of the workspace. The move includes side chats, delegated sessions and earlier sessions of runtime handoffs. A chat in the main checkout or a shared folder gets a new isolated worktree. The original folder stays in place.

A No project session has no checkout. Its move copies all files of its session folder, also ignored files, and uses no Git. [ADR 0016](0016-run-sessions-without-a-repository-in-no-project.md) records this exception. The Git steps below do not apply to it.

1. The server holds new launches and messages for the task. The source runner waits until the session is idle, with no running turn, goal, or background task.
2. The source runner records the index and the worktree as two commit objects, as `git stash` does. The worktree commit includes untracked files. The source runner builds it with a temporary Git index, so the branch and the index of the user do not change.
3. It stores the commits under hidden refs in `refs/odt/snapshots/<moveId>/`.
4. The two runners compare their refs through the server. The source runner sends a pack with the commits of the source `HEAD` and the snapshot objects that the target runner does not have. The server relays the pack.
5. The target runner creates a clean worktree on the source `HEAD` commit. It checks out the task branch when the source `HEAD` is on that branch. It applies its own `worktreeCopyPaths` and worktree scripts.
6. The target runner restores the index and the worktree from the snapshot. Ignored files, such as `.env`, stay on their machine.
7. The runtime adapter exports each native session that can move. The server relays the export, and the adapter imports it on the target runner with the new worktree path. Each other session continues from its history.
8. The target runner becomes the owner of the task when all sessions are ready there. The server then sends the held work to the target runner.

If a step fails, the source runner stays the owner, the target runner deletes its partial worktree, and the server sends the held work to the source runner.

A native transfer moves the complete session and keeps its identity. The [runtime capability](../runtime-integration-guide.md#move-native-sessions) declares this support. A runtime supports native transfer if it meets these conditions:

- The adapter can export the complete session through an official API, which can be experimental, or through a copy of the native session files.
- The runtime can open the imported session in a new path with its official resume operation.
- The adapter can read back the imported history and compare it with the source.

A copy of native session files depends on a format that the runtime can change. The adapter accepts only the runtime versions that its tests cover.

A session without native transfer does not block the move. It continues from its history: the target runner starts a new native session, and the first message gives it the earlier conversation as quoted context. This is the same method as a runtime handoff. The user keeps the earlier transcript, but the agent loses part of its context.

The review names each session that continues from its history and why, and the user confirms this before the move starts. A native transfer that fails during the move stops the move. OpenDucktor does not replace it with a continuation from history.

### Traffic and identity

- All traffic between a client and a runner goes through the server: commands, live events, terminals, files, dev server ports, and HTML previews.
- The runner exposes one protocol. The server relays it unchanged and routes it by `runnerId`.
- The server issues one signed token for each user and runner. The runner verifies this token itself. The server checks runner and workspace permissions.
- A client names each resource by server, runner, and local ID. These IDs stay the same when the network path changes.
- An agent calls its `odt_*` tools on the MCP bridge of its runner. The runtime connects over HTTP on `127.0.0.1` of the same machine. The runner identifies the calling session and runs the browser and HTML preview tools itself. It forwards task and artifact calls to the server. The agent environment holds no server credential.

### Users

- Team members sign in with their Git provider account or with a generic OIDC provider, such as Google, Microsoft Entra, Okta, or Keycloak.
- An administration interface manages users, tokens, and runners. This ADR does not decide its location. It can be a part of the client for administrators, or a small interface that the headless server serves.

### Clients

- A client connects to several servers at the same time, for example a personal server and a team server.
- The workspace rail groups the workspaces by server. Notifications come from all servers. A server change does not reload the window.
- `packages/frontend-core` already gives each connection its own query client and storage. The shell, the app state, the workspace rail, and the notifications need changes to show several servers.

### Data

- The server keeps tasks, session records with their runner, users, permissions, and shared settings.
- The server keeps no copy of session history. The runtime is the only source of history. When a runner is offline, the history of its sessions is not available.
- A runner keeps its checkouts, its overrides, the native runtime config folder of each account, and its token.
- Each new kind of durable data in this ADR needs human approval of its schema before implementation, as `AGENTS.md` requires.

### Protocol compatibility

The server-to-runner protocol is backward and forward compatible from its first version.

- It uses the change rules and tolerant reads of [remote protocol versioning](../remote-protocol-versioning.md).
- Both sides read the data of the other side with tolerant reads. Additive changes keep the protocol version.
- A breaking change adds a protocol version. Each side keeps the handlers of older versions and accepts a range of versions. A user can thus update the server and the runners at different times.

## Options we rejected

- A client that connects to several hosts, with no server. Each machine would keep its own tasks, so one workspace could not run on several machines.
- A thin runner that only runs commands, files, and terminals for a server that keeps all logic. A connection loss would stop the live state, and Git and file access would send many requests over the network.
- A copy of the task store on each machine, synchronized between machines. Workflow transitions do not merge, and OpenDucktor has no offline mode that needs it.
- A server-to-server federation, where a local server shows the workspaces of a team server. It links the servers. Multiple client connections keep each server independent.
- One runner for several servers. Personal and team work need separate accounts and authentication.
- Code transfer through the Git provider remote. It needs write access for each runner and leaves work refs on the provider.
- A new session with the history of the old session for every move. The agent loses the details of its work, so only a session without native transfer uses this method.
- A container for each session on a shared runner. Roles and native runtime settings give enough protection for a team.
- A forced restart of a task on another runner when its runner is offline. It needs fencing of the old runner and can lose unpushed work.
- Rules or automatic selection of runners. Manual selection is enough now.
- A server copy of session history. It makes a second source of history.
- Direct calls between the embedded server and runner. The remote path would get less use and break without notice.
- One token for each user, runner, and workspace. The server already checks workspace permissions.

## Consequences

The rule "one runtime for each kind and host" in the [runtime integration guide](../runtime-integration-guide.md) and [ADR 0010](0010-own-runtime-orchestration-in-a-platform-independent-package.md) becomes "one runtime for each kind and account on each runner".

The runtime integration guide forbids a separate runtime home. A shared runner needs one native config folder for each account. Each runtime needs a check of its supported option for this, such as `CODEX_HOME` for Codex.

The runtime capability contract gets a session transfer capability. Verify the export, the import, and the resume in a new path in each runtime source or contract before you enable `sessionTransfer`.

When the server is offline, agents continue, but their task and artifact tool calls fail until the connection recovers.

Users of a shared runner can read the checkouts and runtime credentials of other users, because all processes run under one system user.

The server carries all client and runner traffic until direct connections exist. Server bandwidth and latency limit large terminal output and dev server ports.

A direct client-to-runner connection needs workspace permission checks on the runner, for example with permissions that the server sends to the runner.

A runner that stays offline blocks its tasks until it comes back. A user can move an important session to a runner that is always on before the source runner goes offline.

The client-to-server protocol gets runner-qualified resource IDs. This change follows [remote protocol versioning](../remote-protocol-versioning.md).

## References

- [Architecture overview](../architecture-overview.md)
- [Remote host protocol](../remote-host-protocol.md)
- [Remote protocol versioning](../remote-protocol-versioning.md)
- [Runtime integration guide](../runtime-integration-guide.md)
- [MCP runtime security](../mcp-runtime-security.md)
- [ADR 0010](0010-own-runtime-orchestration-in-a-platform-independent-package.md)
- [ADR 0011](0011-own-shared-client-behavior-in-a-platform-independent-package.md)
- [ADR 0013](0013-use-one-host-database-for-shared-data.md)
