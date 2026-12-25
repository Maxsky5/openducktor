# Contributing To OpenDucktor

Thanks for contributing. This project is public, but it is still early and the codebase is moving quickly. The best contributions are narrow, well-tested, and aligned with the current product direction.

## Before You Start

- Read [README.md](README.md) for the product overview and end-user install path.
- Read [docs/README.md](docs/README.md) for the documentation map.
- Open an issue or discussion before starting large changes, new features, or architectural refactors.

## Current Product Constraints

- OpenDucktor supports macOS, Windows, and Linux desktop builds.
- The host SQLite database is the source of truth for tasks.
- OpenCode, Codex, and Claude Code are the supported local agent runtimes.
- Runtime integrations may use proprietary services when their executable, authentication, and
  billing requirements are documented and the integration fits the shared runtime contract.

## Quick Start

1. Install the core tools. [Local tooling reference](#local-tooling-reference)
2. Install workspace dependencies from the repository root:

```sh
bun install
```

That install also activates the repository's shared local Git hooks through the root `prepare` script.

3. Start the Electron desktop app:

```sh
bun run electron:dev
```

Useful alternative:

- Browser mode if you want agents to access it with tools like `agent-browser`: `bun run browser:dev`.
- Start the Electron desktop app with CDP when an agent must control it: `bun run electron:dev:cdp`.

## Local Tooling Reference

Core tooling:

- Bun at the version in the `packageManager` field. [Root package manifest](package.json)
- Node.js `24.14` or later
- Xcode Command Line Tools
- The stable Rust toolchain from [rustup](https://rustup.rs). It builds the native process module of `packages/process-native` and the MCP relay of `packages/mcp-relay`.
- `git`
- `opencode`, `codex`, or `claude`

Notes:

- Task data is stored in an OpenDucktor-managed SQLite database. No external task-store CLI is required for normal development.
- VS Code recommends Microsoft's `TypeScript 7` extension and enables its native language service through the tracked `.vscode` settings. Other editors must use a TypeScript 7-aware language server instead of the removed `tsserver` protocol.
- OpenDucktor resolves `opencode` from `PATH` first, then falls back to `~/.opencode/bin/opencode`.
- You can override the OpenCode binary path with `OPENDUCKTOR_OPENCODE_BINARY`.
- The OpenCode executable must provide V2. Read the [runtime integration guide](docs/runtime-integration-guide.md) before you change an adapter or test native migration.
- Claude support uses an external Claude Code installation and its existing authentication. You can
  override its binary path with `OPENDUCKTOR_CLAUDE_BINARY`.
- Azure DevOps Services sign-in uses the OpenDucktor Microsoft Entra public client registration. Register it for accounts in any organizational directory and personal Microsoft accounts, enable public client flows, and add the Azure DevOps delegated `user_impersonation` permission. Development builds can override its public client ID with `OPENDUCKTOR_AZURE_DEVOPS_CLIENT_ID`.
- GitLab.com browser sign-in uses the OAuth device grant of an OpenDucktor GitLab.com application. Register it as a non-confidential application with the device authorization grant and the `api` scope. Its client ID is in `packages/host/src/config/gitlab.ts`. Development builds can override it with `OPENDUCKTOR_GITLAB_CLIENT_ID`.

## Main Development Commands

For the public Astro website, see [the marketing website guide](apps/marketing-website/README.md). Its build and type checks run through the workspace commands. Root formatting also checks Astro templates with the website's Prettier plugin.

The product scenes of the website and the tour are in `packages/product-scenes`. Read [its conventions](packages/product-scenes/CONVENTIONS.md) before you change a scene. After a change to `packages/theme/src/tokens.css`, run `bun run build:theme` in `packages/product-scenes` and commit `packages/product-scenes/styles/theme.css`, `packages/product-scenes/styles/theme-dark.css`, and `packages/product-scenes/styles/theme-midnight.css`. A test fails when a file does not match its source.

For the public user documentation, see [the docs website guide](apps/docs-website/README.md). Write user guides there, not in `docs/`. Run `bun run docs:dev` to preview it.

The development commands need no port, channel, or config-directory environment variable. The OS assigns unused ports, and each command prints its resolved URL and development instance ID. Development hosts publish `runtime/dev-instances/<instanceId>/mcp-bridge.json`; packaged and installed production hosts publish `runtime/mcp-bridge.json`.

Electron desktop:

```sh
bun run electron:dev
```

Run only one Electron development instance in each worktree. Different worktrees can run Electron at the same time because each worktree gets its own renderer port, profile, and MCP discovery file.

Electron desktop with CDP for agent control:

```sh
bun run electron:dev:cdp
```

The command assigns an unused CDP port. It prints `[electron:dev] CDP endpoint: http://127.0.0.1:<port>`. Connect an agent with `agent-browser connect <port>`. Enable CDP only when you need it. Any local process can control the app while CDP is active.

Browser mode for UI validation against the real backend:

```sh
bun run browser:dev
```

The browser command starts the TypeScript host on `127.0.0.1`, serves the shared frontend with Vite, and requires the web shell to use the explicit local-host channel bridge. Shared frontend code must use the shell bridge instead of importing shell internals directly. `bun run lint` checks this boundary with the `no-restricted-imports` rule.

Run the standalone frontend without starting a host:

```sh
bun run browser:client
```

This command opens at `http://127.0.0.1:1421`. It does not load a default host or `/openducktor-config.json`. On the first visit, it shows the host connection screen. Later visits restore the host saved in this browser. To test a connection, keep `bun run browser:dev` running in another terminal, enable Settings, Remote control there, and paste its host address into the standalone frontend. The address needs no `/remote` suffix.

Mobile app for iOS and Android, from the repository root:

```sh
bun run ios
bun run android
```

Read [the mobile app setup](apps/mobile/README.md#setup) for the tools of each platform and the host connection.

To connect a standalone external MCP client, copy the instance ID from the dev-server output:

```sh
OPENDUCKTOR_CHANNEL=dev OPENDUCKTOR_DEV_INSTANCE=<instance-id> bunx @openducktor/mcp@latest
```

## Verification Commands

Run the main workspace checks from the repository root:

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
```

Use `bun run format` to format the repository with `bun fmt`. The `format:check` command is intentionally repo-wide and runs before linting in both CI and the local pre-commit hook. `bun fmt` honors Git ignore files, so generated outputs such as `dist`, `build`, `coverage`, and `.vite` are excluded from this gate. `bun lint` checks JavaScript and TypeScript files in one repo-wide process. `bun fmt` also checks supported data and style files such as JSON and CSS. Neither tool checks SVG files. `bun run lint` also runs `cargo fmt --check`, `cargo clippy`, and `cargo test` for the Rust code of `packages/process-native` and `packages/mcp-relay`, so the `Platform Checks` CI jobs check it on Linux, macOS, and Windows.

`bun lint` reads `.oxlintrc.json`, and `bun fmt` reads `.oxfmtrc.json`. Pass `--no-script` to both commands, and pass `--threads=4` to `bun lint` to limit its memory use. To lint one folder, run `bun lint --no-script --threads=4 packages/host/src` from the repository root. `scripts/toolchain-contract.test.ts` rejects retired tools, nested configurations, missing flags, and other Bun version pins.

`bun run typecheck` runs `bun check --incremental --threads=2 -p tsconfig.json` in each standalone TypeScript workspace and both configurations in MCP. The marketing website keeps `astro check --minimumFailingSeverity warning` and its local TypeScript 6 dependency. TypeScript `7.1.2` remains available for declaration builds and editors. See [Type checking](docs/typechecking.md) for configuration coverage, Bun compiler limits, cache behavior, and upgrade checks.

Useful focused commands:

```sh
bun run --filter @openducktor/core test
bun run --filter @openducktor/electron test
bun run --filter @openducktor/electron typecheck
bun lint --no-script --threads=4 apps/electron/src apps/electron/scripts apps/electron/vite.config.ts
bun run --filter @openducktor/frontend test
bun run --filter @openducktor/host test
```

## Local Git Hooks

Shared local Git hooks run on every commit once you have run `bun install`.

- `pre-commit` runs `bun run format:check`, `bun run lint`, `bun run typecheck`, and `bun run react-doctor:staged` in that order.
- `react-doctor:staged` checks the staged files of the React projects that `doctor.config.json` lists.
- `commit-msg` enforces Conventional Commits.
- `bun run test` does not run during `pre-commit`.
- `git commit --no-verify` still bypasses local hooks; this repository does not try to prevent that.

If you used `bun install --ignore-scripts`, cloned with dependencies already present but hooks inactive, or local Git hook wiring stopped working, reinstall the tracked hooks from the repository root:

```sh
bun run hooks:install
```

Example commit messages:

- `feat: add runtime capability validation for session hydration`
- `fix: keep task workflow transitions fail-fast`
- `docs: rewrite public README and contribution guide`

## Local Data And Config

Packaged Electron uses `~/.openducktor`. Electron and browser development use `~/.openducktor-dev`. Tests use one temporary directory for each Bun test run.

`OPENDUCKTOR_CONFIG_DIR` overrides the default in every scope. Parallel development instances still keep transient profiles and MCP discovery under `runtime/dev-instances/<instanceId>/` in the selected config root.

Electron and web development stop at startup if the selected config directory resolves to `~/.openducktor`. Use a separate `OPENDUCKTOR_CONFIG_DIR` for development. To use the production directory on purpose, stop the host that uses it, then add `--allow-production-config` to `bun run electron:dev`, `bun run electron:dev:cdp`, or `bun run browser:dev`. The flag applies to that launch.

Host code opens `~/.openducktor` only in the installed app, the published CLI, or a development start with `--allow-production-config`. In any other process, such as a test or a script, `resolveOpenDucktorBaseDir` and the host database path stop with an error when they select it. This is also true when `OPENDUCKTOR_CONFIG_DIR` points to it or `HOME` points elsewhere. The MCP server keeps its own resolver, because the agents of the installed app need it. MCP tests use the config directory of the test preload.

Important paths:

- config file: `<config-root>/config.json`
- Electron and web lifecycle logs: `<config-root>/logs/` (daily files, retained for 30 local calendar dates)
- shared host database: `<config-root>/database.sqlite`

OpenDucktor uses one SQLite database per config root. Read [host database operations](docs/host-database.md) for upgrade, backup, and recovery.

## Development Expectations

- Keep changes consistent with the current hexagonal boundaries.
- Update shared contracts first when a cross-layer payload changes.
- Do not add fallback logic that hides failures.
- Prefer actionable errors over silent defaults.
- Keep docs in sync with behavior when changing workflows, runtime contracts, or security assumptions.

## Tests

- Add or update tests for non-trivial behavior changes.
- Frontend behavior changes should include frontend tests.
- Core, adapters, MCP, and host changes should include targeted tests in the touched area.
- Run all [verification checks](#verification-commands) before you complete any change.

## Pull Requests

Use [pr-spotlight](.agents/skills/pr-spotlight/SKILL.md) when a diagram or short animation helps reviewers understand a PR. Ask Codex, OpenCode, or Claude Code to use `pr-spotlight`, or follow its setup and render commands.

When opening a pull request:

- Explain the user-facing or maintainer-facing problem being solved.
- Keep the change set focused.
- Call out any follow-up work that is intentionally left out.
- Mention any setup assumptions, migrations, or breaking changes.

## Commit Messages

Use Conventional Commits.

The shared `commit-msg` hook validates this locally before the commit is created.

Examples:

- `feat: add runtime capability validation for session hydration`
- `fix: keep task workflow transitions fail-fast`
- `docs: rewrite public README and contribution guide`
