# OpenDucktor web runner

The web runner opens OpenDucktor in a browser. It uses the same React frontend and TypeScript host contract as the Electron app.
The web runner needs Node.js 24.14 or later. It uses `node-pty` to run terminals.

## Start the runner

Use the published package with Node.js. This command does not need Bun:

```sh
npx @openducktor/web
```

Use Bun for repository development and workspace commands:

```sh
bun run browser:dev
```

Both commands start a loopback-only host and serve the shared frontend. The launcher binds both servers to `127.0.0.1`, and the browser config uses that loopback URL. See [the remote host protocol](remote-host-protocol.md) for Electron and web remote enablement, QR discovery, mobile contracts, proxy setup, and recovery.

Select Settings, Remote control to let clients reach this host. Use the host icon at the bottom of the workspace rail, left of Settings, to choose the host this client uses. Sharing is off until you turn it on. Changes take effect without a restart. The host keeps the setting, so sharing that is on starts again at the same address when the host restarts.

## Run a solo server

Use the `openducktor` command from `@openducktor/web`. You can also run `npx @openducktor/web server` or `npx @openducktor/web runner` with the same options. Without a subcommand, the CLI starts the local browser app with an embedded runner.

The server needs no frontend or embedded runner. It serves the workspace list, tasks, saved session records and runner controls even when no runner is online. Each client connects to one server at a time.

### Start the server and pair a client

1. Choose a server config directory. Before you upgrade an existing installation, make a [matched backup](host-database.md#backup-and-downgrade).
2. Start the server. It listens on `127.0.0.1:14328` by default. Use `--port 0` to let the OS choose a port. The command prints the listen address, public endpoint and instance ID.
3. For other devices, configure a [reverse proxy](remote-host-protocol.md#web-entry-points-and-proxies) with HTTPS. Use the complete public URL, including its path, in `--remote-endpoint`. Clients need a network address even if the proxy and server share a machine.

This example uses a proxy that forwards the work routes under `/work`.

```sh
openducktor server --config-dir /srv/odt/server --host 127.0.0.1 --port 14328 --remote-endpoint https://host.example/work
```

In a second terminal on the server, use the same OS account and server directory. If several servers use that directory, add `--instance <id>` to each operator command.

```sh
openducktor server pair --config-dir /srv/odt/server
```

In Host connection on desktop, the web client or the mobile app, enter the printed address and six-digit code. Pair only devices that you trust with all your work. The code admits one client. Pairing stops after five minutes, five incorrect codes or a successful connection. Use `openducktor server stop-pairing --config-dir /srv/odt/server` to close the window early. A paired client saves its access for the next connection.

### Connect a runner

1. Install Git, Node.js 24.14 or later and your coding agents on the computer that will run the work.
2. On desktop or web, open **Settings** and select **Runners**. On mobile, open **Host** and select **Runners**. Select **Connect runner**.
3. If the local host asks you to enable Remote control, select a private network that both computers use. For an HTTPS proxy, enter its public address in **Advanced**. Select **Enable Remote control**. The registration command appears when the listener is ready.
4. Check the server address in the command. HTTP exposes credentials and work. Run a command with `--allow-http` only if you accept this risk for that address on a protected network. Copy the command and run it in a terminal on the runner computer. Select **npx** for a new installation or **Installed CLI** if you already have `openducktor`.
5. Paste the one-time token at the terminal prompt and press Enter. The terminal hides the input. Keep the terminal open while you use the runner.
6. When the runner comes online, select **Set up repositories**. For the first repository, select **Set up workspace** on desktop or web. On mobile, use [New workspace](../apps/mobile/README.md#runners).

### Find a repository to clone

In **New workspace**, select **Clone**. Select **Paste URL** for an HTTPS or SSH address without credentials. To search an account instead, select its provider. The server searches with the account in the table. The selected runner uses its own Git credentials to clone the repository. Select **Cancel clone** to stop a running clone and keep your input.

| Provider | Account | Search |
|---|---|---|
| GitHub | The active `gh` account on the server. Sign in with `gh auth login`. | Search the repositories that the account can access on GitHub.com. |
| GitLab | An account saved in OpenDucktor. The list shows the name and instance of each account. If none is saved, connect one before the search. See [what you need](../apps/docs-website/content/git-and-pull-requests/gitlab.mdx#before-you-start). | Search projects that the account belongs to on its instance. An `http://` instance has no search. Paste the SSH address instead. |
| Azure DevOps Services | The connection of an open workspace, after you select **Allow and search**, or a **New connection**. Both allow the search of one organization and the reuse for the new workspace. See [how to reuse an account](../apps/docs-website/content/git-and-pull-requests/azure-devops.mdx#search). | Search the repositories of one organization. For Azure DevOps Server, paste the Git address. |

Select the repository and check its address and destination folder. If the provider supplies an SSH address, you can switch between HTTPS and SSH. Select **Clone**.

### Set up a repository on a computer

To use another computer for the same workspace, turn on **Link another runner after creation** in **Workspace details**. For an existing workspace, right-click its icon and select **Link another runner**. The link does not change the current runner of the workspace. You can also start from Settings. On mobile, use the steps in [Runners](../apps/mobile/README.md#runners).

1. Open **Settings** and select **Runners**. If the list shows more than one computer, select the computer that will run the work.
2. Select **Link repository** next to the workspace. In **Existing folder**, open the Git repository and select **Link folder**. To get a new copy, select **Clone**. This option uses the Git provider of the workspace. For a self-managed GitLab instance or Azure DevOps Server, it clones over HTTPS only. To use SSH there, clone the repository on that computer, then select **Existing folder**.
3. Check the folder and review any shared settings and workflows. You can open the repository without trusting it.
4. To change the folders later, select **Configure** next to the repository on that computer. Use **Change** next to the repository folder or the worktree folder. A change to the repository folder clears trust.

### Change repository settings

- Use **Settings** > **Repositories** for workspace defaults. If several computers have the same repository, use **Runner** at the bottom of the repository menu to read branches and shared settings from one computer.
- Use **Settings** > **Runners** for changes on one computer. Select **Configure** next to the repository to change its actions, worktree settings or environment variables. Use **Reset** to remove a custom value.
- Use **Scripts** > **Environment variables** in the repository settings for workspace defaults. New terminals, repository actions and worktree removal commands use these values. Keep secrets in runtime profiles.
- When the built-in runner is the only computer and it is online, the app hides the runner selector.
- If the workspace has folders on more than one computer, right-click its icon and select a workspace runner. Existing tasks and sessions stay on their original computer.
- In a new workspace session, choose the runner next to **Current checkout**.

### Choose models for all runners

Open **Settings** > **Models** to turn models on or off, select favorites and set the default models. The page opens on **All runners**. These choices apply to every runner, also to a runner that you connect later.

To make an exception, select one runner at the top of the page. You can do this while the runner is offline. The reset button beside the runner removes its exceptions. See [Models](../apps/docs-website/content/models.mdx).

### Register from the CLI

On the server, create a token for the new runner.

```sh
openducktor server token create --config-dir /srv/odt/server
```

The server shows the token once. Keep the token private. It admits one runner within 15 minutes. To cancel an unused token, use **Revoke token** under **Pending connections** or run `openducktor server token revoke <token-id> --config-dir /srv/odt/server`.

On the runner computer, use the printed address. This example uses a profile named `laptop`.

```sh
openducktor runner --profile laptop --server https://host.example/work
```

Paste the token at the prompt. For automation without a terminal, supply `--token <token>` with `--server`. Keep the token out of command history and service logs.

The runner opens an outbound WebSocket. It needs no public port. Use HTTPS. HTTP exposes the credential, code and work to anyone who can read the connection. Outside loopback, use `--allow-http` only at registration if you accept this risk on a protected network. The runner saves consent only for that address.

Use a separate profile for each runner on a machine. Each profile has its own local ports, runner credential, store and runtime profiles. The default root is `<config-root>/runners/default`. Use `--profile <name>` to change `default` or `--config-dir <root>` to specify the entire runner directory. Keep it separate from the server directory and other runner directories.

Stop the running process before you restart the same profile or directory. Omit the token and URL. The runner uses its saved credential and reconnects only to the same server and endpoint.

```sh
openducktor runner --profile laptop
```

### Configure agent profiles

In **Settings** > **Agent runtimes**, select the runner. Changes to a runtime profile apply only to that runner.

The default profile uses the account that is signed in to the runtime on that machine. Run the runner as the operating system user who signed in. To use a different Codex or Claude account, add a profile and set its login folder.

### Restore the same runner

If registration stops before the runner confirms it saved the credential, check the runner ID in Settings, Runners. If the ID is registered, revoke its access and select **Reconnect** for that runner. You can also create a token for that ID on the server. Use the original runner directory, server URL and new token for registration. A different runner with the same name cannot take over its tasks. If registration did not reach the server, cancel the unused token and create a new one.

```sh
openducktor server token create --runner <revoked-id> --config-dir /srv/odt/server
```

Revocation blocks access and closes the links. A connected runner stops with its agents and terminals. A disconnected machine keeps its processes until it next contacts the server. Revocation preserves files, assignments and session records. Tasks wait and native history stays unavailable until you restore the runner.

### Forget a lost runner

If you cannot restore the machine, remove its runner so that its tasks and workspaces do not wait for it.

1. Open **Settings** > **Runners** and select the runner.
2. Open its menu and select **Revoke access**. Only a revoked runner can be forgotten.
3. Select **Forget runner** next to **Reconnect**.
4. Read the number of affected workspaces, tasks and sessions, then select **Forget runner** to confirm.

The server deletes the saved sessions of this runner. You cannot undo this action. The tasks stay, and you can start them on another runner, close them, reset them or delete them. The workspaces stay without this checkout. OpenDucktor also removes the saved Azure DevOps connection of the lost folder, but only if all other computers of the workspace are online. Start them before you forget the runner. If the workspace has no other connection, connect an account again in its Git settings. OpenDucktor does not change the files, worktrees, branches and native history on the machine.

If the machine comes back, select **Connect runner** and register its original profile with the new token. It becomes a new runner without its earlier tasks and sessions. Link its repositories again.

### Protect secrets on headless Linux

Use the OS keychain when available. On Linux without Secret Service, create a private key file once, outside the config directory. Use a separate key for each service. The following example creates a new directory and file as the service user. If the directory exists, stop and locate the original key.

```sh
umask 077
mkdir "$HOME/odt-server-key" && openssl rand -out "$HOME/odt-server-key/key" 32
```

Add `--secret-key-file "$HOME/odt-server-key/key"` to each server start. Use the runner's own key file for each runner start, including registration. The file must contain 32 raw bytes. Only its owner can have access. Do not use a symbolic or hard link.

This option protects new runner credentials and runtime profile secrets on the runner and new GitLab and Azure DevOps secrets on the server. For GitHub, use `gh auth login` as the server user. Keep existing OS credentials in their original store. The key file cannot replace an OS credential.

OpenDucktor checks that Secret Service is available before it saves the first credential there. If the check fails, nothing is saved and you can start again with `--secret-key-file`. A runner checks its credential store before it sends the registration token, so a store that cannot open does not use the token.

For an unreadable encrypted record, restore its original key and the matching [credential files](host-database.md#backup-and-downgrade). Never generate a replacement key for existing data.

### Use a workspace on two machines

1. In workspace setup, select an online runner and an existing folder or clone a provider repository to a new folder. Git uses the credentials of the runner user. For a workspace on a second runner, select **HTTPS** or **SSH** if the form shows both. A clone never asks a question on the runner, so save the SSH host key and load an SSH key with a passphrase into the SSH agent first. A clone uses the SSH key that your Git configuration selects for the destination folder, for example with `includeIf "gitdir:~/work/"`. Keep secrets out of clone URLs.
2. [Set up the repository on the other computer](#set-up-a-repository-on-a-computer). Each runner can have one folder for that workspace.
3. When you open a checkout, review its settings, commands, environment and workflows. Trust only files that you have checked. You can continue without trust and review them later. Each checkout has separate trust and overrides.
4. Check the runner, branch, profile and model when you start a session. The client remembers the runner of the last successful manual launch for that workspace. Without an existing selection, it prefers an online embedded runner, then the first online runner with a checkout. If all are offline, it shows the first eligible runner and waits for a connection.
5. Keep assigned tasks and their side chats on their original runner. If it disconnects, wait for [session recovery](remote-host-protocol.md#session-facts-and-recovery) before you decide whether to resend a message. Draft text and new attachments stay on your device until you send or queue them.

## Test a standalone client

```sh
bun run browser:client
```

This command serves only the frontend at `http://127.0.0.1:1421`. It starts with no selected host on the first visit and restores the host saved in this browser on later visits. It does not start a host process or fetch runtime configuration. It uses a separate Vite cache so it can run beside `bun run browser:dev`. The fixed frontend address keeps the same local storage across restarts.

Keep the host runner open in a second terminal. In that app, turn on Remote control in Host connection or Settings, select Add device, and copy the host address. Enter the address and the pairing code on the standalone client's connection screen. A direct address looks like `http://192.168.1.9:14328`, with no path suffix.

## Standalone web client

`https://app.openducktor.dev` serves the standalone web client of the latest stable release. The browser connects directly to the host; the site does not forward host work. A stable release deploys the site, as [Deploy the web client](release-process.md#deploy-the-web-client) explains.

On the host computer, turn on Remote control, select Add device, and copy its host address. Open the client on the other device and enter that address and the pairing code. The client remembers the host in this browser.

### Limits of a hosted client

- The host address must use HTTPS. For an HTTP address, the client shows "This web app needs an HTTPS host address." The default Remote control address, such as `http://192.168.1.9:14328`, does not work. Put the host behind Tailscale Serve or another HTTPS proxy, as [Web entry points and proxies](remote-host-protocol.md#web-entry-points-and-proxies) shows.
- The host address cannot be a loopback address, such as `https://localhost:14328`. Use a network address on the host computer too.
- The site serves one client for all hosts. Run the latest stable release on each host. The client refuses data from an older host and tells you to update it.
- Reload open tabs after a release. A tab of the earlier client can fail when it loads a file that the release removed.

### Local network access

Chrome 142 and later ask for permission before a public site connects to an address on your local network. Private network addresses and Tailscale addresses (`100.64.0.0/10`) are local, so a host behind Tailscale Serve or a LAN HTTPS proxy causes this prompt. Allow access when Chrome asks.

If you block access at this prompt, the client shows "This browser blocked access to your local network." and stops reconnecting. To allow access again, open the browser's site settings for the client, allow local network access, and select Retry.

### Deploy your own copy

Build the client:

```sh
bun run --filter @openducktor/web build:client
```

Deploy `packages/openducktor-web/dist/client` to the root of a static HTTPS site. The client needs no server code or configuration file. It uses hash routes, so the site needs no fallback page.

The build writes the security headers to `dist/client/_headers`. Cloudflare and Netlify read this file. On another static host, send the same headers from the host configuration. The Content-Security-Policy blocks framing and scripts from other origins, because a page that runs the client has full work access to the host. The rules name no domain, so they work on any site.

The source of the headers is `packages/openducktor-web/client/_headers`. When a client change loads a script, style, or font from a new origin, update this file in the same change.

Add the origin of your site in the host's Advanced, Other web clients field. The host already allows `https://app.openducktor.dev`.

## Serve the runner on another machine

The runner can serve browsers on the network, for example from a VPS on a Tailscale tailnet. The launcher then uses remote browser configuration with a negotiated work endpoint. It also prints a private loopback operator URL for the same host.
The launcher rejects a non-loopback HTTP browser origin before it starts services, with an error that explains the HTTPS requirement.

Network browsers need HTTPS, including on a Tailscale tailnet. Plain HTTP at a non-loopback address does not provide the browser APIs that OpenDucktor needs at startup. Use the [same-origin HTTPS proxy setup](#serve-both-apps-under-one-origin) below.

The `--host` value is the bind address for the network frontend and remote work listener. The private local backend stays on loopback. The `--external-url` value is the origin browsers use to reach the frontend. The host URL derives from the same host and the backend port.

Restrict access before you start the runner:

- Keep the HTTP listeners on `127.0.0.1` when an HTTPS proxy forwards requests to them.
- Or allow only the Tailscale subnet in the firewall, for example `ufw allow from 100.64.0.0/10`.
- Keep the listener on a protected network. A paired client can control the server and its runners.

The production static frontend and the backend accept only requests whose `Host` header is a loopback host, the bind host, or the `--external-url` host. Requests with any other `Host` header get a `403` response. This check protects against DNS rebinding.

The workspace frontend uses Vite's Host checks instead. Vite allows all IP literals, `localhost`, and `.localhost` subdomains by default, plus the configured bind and external hostnames. Host checks do not authenticate clients. Restrict network and proxy access in both modes.

Automatic browser hostname alignment supports only `localhost`, `127.0.0.1`, and `::1`. To use another loopback hostname, such as `runner.localhost`, configure that browser origin with `--external-url` and open that URL. Vite accepting a hostname does not grant backend access.

The launcher fails fast when it binds a non-loopback host without `--external-url`. Browsers on another machine cannot reach a loopback backend URL.

## Serve both apps under one origin

A reverse proxy can expose the frontend and the host on the same origin and port. The runner then needs no CORS and no second port. Use `--base-path` to mount the host under a path:

```sh
npx @openducktor/web --host 127.0.0.1 --external-url https://machine.ts.net --base-path /api
```

The network browser config uses `https://machine.ts.net/api` as the work endpoint. Forward only that namespace to the remote listener. The listener accepts the complete configured prefix or a prefix stripped to `/`:

- Tailscale Serve keeps the prefix: `tailscale serve --bg --set-path /api http://127.0.0.1:14327`
- Caddy can retain it with an exact-and-child path matcher: `@remote path /api /api/*`, then `handle @remote { reverse_proxy 127.0.0.1:14327 }`.
- nginx can strip it with both `location = /api { proxy_pass http://127.0.0.1:14327/; }` and `location /api/ { proxy_pass http://127.0.0.1:14327/; }`.

The first `--base-path` segment must not match a backend route namespace: `health`, `session`, `shutdown`, `channel`, `local-attachment-preview`, `task-assets`, `terminal`, or `browser`. This restriction also applies to nested paths, such as `/channel/custom`. Use `/api`, `/api/v1`, or another nonconflicting path so that unprefixed routes remain reachable.

The example mounts the host at port 443, which differs from the frontend port 1420. The launcher logs an info message about this port mismatch. It is expected behind a proxy.

The frontend stays at the origin root, for example `tailscale serve --bg http://127.0.0.1:1420`. A same-origin deployment also gives the session cookie the `Secure` flag when the origin uses `https`.

The runner serves HTTP behind the proxy. Set `--external-url` to the HTTPS origin that browsers open. Tailscale encryption alone does not make a plain HTTP page a browser secure context.

Without `--base-path`, the browser reaches the host on the backend port, so the proxy must terminate TLS for that port too. The launcher logs an info message with the exact host URL when this case applies.

## Architecture

- `packages/frontend` owns the React app, `bootstrapOpenDucktorShell`, and `ShellBridge` types.
- `packages/frontend-core` owns the shared client behavior and the `ClientConnection` that the bootstrap creates for the selected host.
- `apps/electron` implements the bridge with the host channel of its main process and preload IPC for shell functions, and delegates host work to `@openducktor/host`.
- `packages/openducktor-web` implements the bridge with one host channel WebSocket per browser tab, and HTTP for files and operator actions.
- `packages/openducktor-web/src/typescript-host-backend.ts` owns its host and private browser backend.
- `packages/remote-host` attaches the shared network work interface to either shell.
- `packages/openducktor-web/src/browser-tabs` holds the frame routes and the browser part of the shell bridge. The preview proxy and the forward owner are in `packages/remote-host`.

Shared frontend code cannot import shell internals. `getShellBridge()` returns `ShellPlatform`, which has no host members, so production frontend code reaches the host only through its client connection. `bun run lint` checks the import boundaries with two rules: `no-restricted-imports` for shell imports in the shared frontend, and `architecture/allowed-imports` for the frontend core.

### Host channel

Each browser tab opens one WebSocket to `/channel`. It carries host commands, host events, notifications, task event streams, and the remote access state of the local operator. Browsers allow only six HTTP/1.1 connections per site, and long-lived streams used to fill them when two or more tabs were open. WebSockets do not count against that limit, so any number of tabs keeps working. [The remote host protocol](remote-host-protocol.md#host-channel) defines the messages, which the remote clients also use.

The channel authenticates the host session and streams the shared event bus for all repositories. Repository names select browser listeners; they do not restrict access. The transport does not support sessions authorized for only one repository.

The channel keeps one replay cursor for non-task host events. Run, runtime, and Workspace Session events use the `message` event name. Browser tab events use the `browser` event name, so many tab updates cannot evict other events. Live-session events use `agent-session-live:` followed by the JSON-encoded repository path. The header of each event frame names its event, and the envelope follows as the frame body. The browser parses and validates a body only when a listener observes that event name. Events for unobserved repositories still cross the connection and advance its cursor. The cursor contains the host epoch, so a cursor from an earlier host process cannot replay. The host keeps a bounded replay buffer for each event name, so a busy repository cannot evict the events of another one. A total byte limit for all buffers evicts the oldest events first. The answer to `events.open` ends the replay. It names the event names with evicted events and reports a host change. A complete replay keeps the live-session collections and the Workspace Session lists. Listeners of an affected event name read their state again. Restart the host and reload the browser together when this event framing changes.

The tab opens the channel when the first listener, subscription, or command needs it, and closes it when nothing uses it. After a loss, the tab reconnects with a backoff from 0.5 to 5 seconds. It sends its cursors again, attaches its task leases again, and the host replays the unacknowledged task frames. A lease that the host no longer has fails its task stream, and the stream subscribes again from its acknowledged cursor. A command that waits for a closed channel starts one connection attempt at once and fails with the error of that attempt. Each attempt has a 10-second deadline that covers the session request, the handshake, and the replay. A stalled session request ends with the attempt, and the next attempt sends a new one. Callers share one session request, and it stops when its last waiting caller stops. A command whose channel closes fails; the tab does not send it again.

## Browser tabs

The local web app keeps user tabs on its own runner in frames. Agent tabs and remote pages use [live views](browser-tabs.md#live-views).

### Browser setup

The first live page starts the Chrome for Testing download. To prepare it before use, run `npx @openducktor/web browser setup` on the runner. If you installed the CLI, use `openducktor browser setup`. Use the same `--profile <name>` or `--config-dir <root>` as the runner. For a web runner, specify its config root. Registration is optional.

On Linux x64 and ARM64, setup checks libraries and fonts and tries a sandboxed start. The first download needs `unzip`. On Debian and Ubuntu, setup can install it with the other dependencies. Setup asks before it updates the APT lists. It uses those lists to select the package names and asks before it installs the packages. Other distributions and noninteractive runs need manual installation. Missing fonts give a warning. A failed start returns an error. For a sandbox error, follow the instructions for the runner account, container or [AppArmor profile](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md). Setup never changes a security rule.

Keep the sandbox on. The runner and web runner accept `--no-browser-sandbox` for one run only. A harmful page can then get the access of the runner account.

### Routes

| Route | Access | Use |
| --- | --- | --- |
| `GET /runner-stream` | Local channel session | Relay a live view or port stream |
| `POST /browser/forward` | Local shell with app token | Manage port forwards |
| `POST /browser/frame-source` | `x-openducktor-app-token`, and an `Origin` of `http://localhost`, `http://127.0.0.1`, or `http://[::1]` | Tells the app how to show a page in the iframe of a tab |

- For a page of the host, the route starts the preview proxy of its dev server and returns its origin.
- For another site, the host reads the frame rules of the site and returns `direct` or `refused`. A site that does not answer gives `502` with the reason.

## Access control

The private local browser backend retains two tokens for each run. These tokens do not admit remote work:

- The control token authorizes launcher calls such as `/shutdown`. The launcher sends it in `x-openducktor-control-token`.
- The app token starts a browser session. The browser sends it once to `/session` in `x-openducktor-app-token`.

The host then sets the HttpOnly `openducktor_web_session` cookie for the host channel, terminals, and attachment previews. Browser WebSockets cannot send headers, so the channel uses the cookie. Tokens do not appear in URLs.

The session cookie is `HttpOnly; SameSite=Strict`. The host adds the `Secure` flag when the frontend origin uses `https`, so TLS deployments get a secure cookie without extra configuration. Plain HTTP browser use is limited to loopback origins.

The host CORS allowlist includes the configured frontend origin, its hostname without a trailing dot, and loopback origins at the frontend listening port. Browser requests from other origins get a `403`. CORS permission does not make cross-site session cookies work. With a remote or HTTPS `--external-url`, open that URL, not a direct HTTP frontend URL. The launcher displays only the configured external URL in these modes, including HTTPS loopback origins. Use the configured hostname consistently; accepting both dotted and undotted origins does not make their cookies interchangeable. The host channel and terminal WebSockets check the origin, the session cookie, and the WebSocket subprotocol. The `/shutdown` route requires the launcher control token, which the browser never receives.

The launcher serves the browser config through `/openducktor-config.json` without authentication. Local mode includes its automatic app token. Network mode includes only the negotiated work endpoint. Restrict access as described in [Serve the runner on another machine](#serve-the-runner-on-another-machine).

Workspace mode serves the frontend with the Vite dev server. The dev server exposes its module graph and `fs.allow` paths, so use production mode (`npx @openducktor/web` without `--workspace`) on a remote machine. The launcher restricts Vite `fs.allow` to the web package, the frontend sources, and the workspace `node_modules` directory, and allows the external URL hostname when it is not an IP address.

The local browser shell requires a backend URL and automatic app token. The remote browser shell requires a complete remote work endpoint and negotiates compatibility. The launcher injects an explicit `local` or `remote` mode through `/openducktor-config.json`. Neither mode switches paths when connection fails. The host accepts a configured `http` or `https` origin without user info, path, query, or fragment. The port is optional. The web host does not fall back to a desktop runtime route.

## Package

The published `@openducktor/web` package contains:

- `dist/cli.js` for the launcher and TypeScript host.
- Shared `dist/*.js` chunks and `dist/generated-image-worker.js`.
- `dist/drizzle/**`, `dist/drizzle-host/**` and `dist/drizzle-runner/**` for the SQLite migrations.
- `dist/web-shell/**` for the built browser UI.
- `dist/client/**` for the standalone static browser client.

The package retains native runtime dependencies and `playwright-core`, and bundles the other JavaScript dependencies of the host.
See [build and packaging](build-and-packaging.md) for the dependency rules and size measurements.

`.github/workflows/publish-web.yml` builds and checks the package. It runs `scripts/prepare-web-publish-packages.ts` and `npm publish --dry-run`, then publishes through npm Trusted Publisher.

`bun run browser:dev` runs the same launcher in workspace mode and serves the local frontend with Vite. Both modes stop with an error when config, session setup, or a host command fails.

The web runner supports local browser use and network use through `--host` and `--external-url`. Its platform behavior follows the TypeScript host and local runtime discovery.

## Verify a change

```sh
bun run lint
(cd packages/openducktor-web && bunx vite build --outDir /tmp/openducktor-web-vite-build --emptyOutDir)
bun run --filter @openducktor/frontend test
bun run --filter @openducktor/web test
bun run --filter @openducktor/web typecheck
bun run --filter @openducktor/web build
```

Before a release, also run the root lint, typecheck, test, and build. Test the live browser app. Test desktop changes with `bun run electron:dev` or a packaged app before you publish the draft.
