# @openducktor/web

Local browser runner for OpenDucktor.

```sh
npx @openducktor/web
```

The runner needs Node.js 24.14 or later. It uses Node and `node-pty` for the host and terminal processes. The CLI starts the host on `127.0.0.1`, waits for readiness, serves the bundled frontend, and shuts the host down when the process exits. The browser shell receives an app token and opens an HttpOnly host session cookie through `/session`.

Production session cookie names include a hash of the resolved configuration root and browser backend endpoint, including its base path. Runners on one hostname can use separate ports or base paths without replacing each other's cookie. A restart at the same root and endpoint reuses the name with a fresh token. Reload the browser page to establish the new session. A change to the root or endpoint can leave an old cookie, which the runner does not clear.

## Run a solo server and a runner

The package also installs `openducktor` and `openducktor-web`. Use `openducktor --help` for all options. A server needs no frontend. The default listener uses loopback. Configure an HTTPS proxy for other devices.

```sh
openducktor server --remote-endpoint https://host.example/work
```

From a second terminal on the server, run `openducktor server pair` for a client code or `openducktor server token create` for a runner token. You can also select **Connect runner** in **Settings** under **Runners**. Keep codes and tokens private.

```sh
openducktor runner --profile laptop --server https://host.example/work
```

Run the command on the runner computer with the server address. Paste the token at the hidden prompt. For automation without a terminal, supply `--token <token>` with `--server`.

Restart with `openducktor runner --profile laptop`. Use a different profile for each runner. Read the [setup guide](https://github.com/Maxsky5/openducktor/blob/main/docs/web-runner.md#run-a-solo-server) for proxy setup, recovery and Linux key files.

## Development

From the OpenDucktor repository root:

```sh
bun run browser:dev
```

Workspace mode runs the Node host in-process and serves the frontend with Vite. The development script builds the Node CLI and MCP helper before it starts them. Published installs use bundled static frontend assets and the Node host in `dist/cli.js`.

Workspace mode lets the OS assign frontend and backend ports, prints both resolved URLs, and publishes external MCP discovery to `runtime/dev-instances/<instanceId>/mcp-bridge.json`. Published installs keep fixed default ports and use `runtime/mcp-bridge.json`. For automatic development discovery, external MCP clients must set `OPENDUCKTOR_CHANNEL=dev` and the printed `OPENDUCKTOR_DEV_INSTANCE` value. Clients can instead use `ODT_HOST_URL` or `--host-url`.

## Downloads and caching

Published installs compress larger text responses when the client supports gzip. Browsers can reuse unchanged application files and load the current files after an upgrade.

Runtime configuration and connection credentials stay fresh. Live events stream without compression. Clients without gzip support receive the original content.

## Options

```sh
npx @openducktor/web --port 1420 --backend-port 14327
```

- `--port`: frontend server port; `0` lets the OS assign it
- `--backend-port`: local TypeScript host port; `0` lets the OS assign it

## Release contents

The npm package must include:

- `dist/cli.js` and its shared `dist/*.js` chunks
- `dist/openducktor-mcp.js`
- `dist/native`
- `dist/generated-image-worker.js`
- `dist/drizzle/**`
- `dist/drizzle-host/**`
- `dist/drizzle-runner/**`
- `dist/client/**`
- `dist/web-shell/**`

The release workflow builds the CLI and web shell, verifies package contents, dry-runs npm packaging, and publishes `@openducktor/web` with its Node runtime dependencies.
