# OpenDucktor

OpenDucktor is an Agentic Development Environment built around tasks, repositories, and local agent runtimes.

Each task on the Kanban board moves through a workflow, and agents run its steps. The specification, the plan, the QA report, and the pull request stay on the task.

Read the user documentation at [doc.openducktor.dev](https://doc.openducktor.dev/).

![OpenDucktor Kanban board](docs/assets/screenshots/kanban-board.webp)

<details>
<summary>More screenshots</summary>

![Welcome step of the setup wizard](docs/assets/screenshots/onboarding-welcome.webp)

![Configure coding agents step of the setup wizard](docs/assets/screenshots/onboarding-coding-agents.webp)

![Start Spec session dialog with the runtime and model picker](docs/assets/screenshots/start-spec-session.webp)

![Spec session with the specification document panel](docs/assets/screenshots/agent-studio-spec.webp)

![Spec session with a question that needs an answer](docs/assets/screenshots/agent-studio-question.webp)

![Builder session with the branch changes panel and a diff](docs/assets/screenshots/agent-studio-builder.webp)

![Builder session with a file open beside the chat](docs/assets/screenshots/agent-studio-file-preview.webp)

![Builder session with pull request checks and comments](docs/assets/screenshots/agent-studio-pull-request.webp)

![A session that creates a task](docs/assets/screenshots/agent-chat-create-task.webp)

![Workflow editor with a custom bug triage workflow](docs/assets/screenshots/workflow-editor.webp)

![Usage page with the tokens of each runtime](docs/assets/screenshots/usage.webp)

![Agent runtimes settings with sandbox mode](docs/assets/screenshots/settings-agent-runtimes.webp)

![Default models and the model list for all runners](docs/assets/screenshots/settings-default-models.webp)

![Notification settings](docs/assets/screenshots/settings-notifications.webp)

</details>

## Install OpenDucktor

### Desktop app

macOS arm64, macOS x64, or Linux x64:

```sh
curl -fsSL https://raw.githubusercontent.com/Maxsky5/openducktor/main/install.sh | sh
```

Windows x64 (PowerShell):

```powershell
irm https://raw.githubusercontent.com/Maxsky5/openducktor/main/install.ps1 | iex
```

Homebrew on macOS:

```sh
brew install --cask Maxsky5/openducktor/openducktor
```

### Web runner

The web runner opens OpenDucktor in your browser on macOS, Linux, or Windows. It needs Node.js 24.14 or later.

```sh
npx @openducktor/web
```

[Install and update](https://doc.openducktor.dev/install-and-update/) has more install options and the update steps. To use OpenDucktor from a phone or another computer, see [Remote control](https://doc.openducktor.dev/remote-control/) and [Mobile](https://doc.openducktor.dev/mobile/#get-the-app).

## Prerequisites

- Git 2.41 or later.
- OpenCode V2, Codex, Claude Code, or Antigravity, installed and signed in. See the [minimum versions](https://doc.openducktor.dev/harnesses/#install).
- For pull requests on GitHub, the GitHub CLI (`gh`), signed in with `gh auth login`.
- For GitLab and Azure DevOps, a sign-in or an access token in OpenDucktor. A self-managed GitLab needs version 17.4 or later.

Complete the native migration of OpenCode before you open sessions of OpenCode V1.

## Features

- A Kanban board for each repository, with import of GitHub, GitLab, and Azure DevOps issues.
- Custom workflows with a visual editor and YAML import and export.
- Autopilot rules that start the next step when a task changes state.
- Workspace sessions for work without a task.
- A default model, an effort, and permissions for each role.
- Delegation to a model of another runtime, side chats, and a change of runtime in the same session.
- Goal mode, where an agent works turn after turn until its goal is met.
- Terminals, a file editor, diffs with review comments, and a browser that agents can use.
- The CI checks, reviews, and comments of a pull request next to the session.
- Editable system prompts, reusable prompts, and repository actions.
- Settings and workflows that a team shares through the repository.
- A usage page with the tokens and the estimated cost of each runtime.
- An MCP server, [`@openducktor/mcp`](packages/openducktor-mcp/README.md), that gives other agents the tasks and the sessions.

## How it works

The built-in workflow has four agent steps:

1. Spec asks you about the open decisions and writes the specification.
2. Planner reads the specification and the code, and writes the implementation plan.
3. Builder writes the code and the tests, and commits them on the task branch.
4. QA checks the build against the specification and the plan. A rejection sends the task back to the Builder.

You then review the changes, and merge the task branch or open a pull request. A task or a bug can skip Spec and Planner.

The sessions of a task share one Git worktree, so your own checkout does not change. The agents read and change the task through the `openducktor` MCP server. The host validates each change and keeps the tasks in a local SQLite database.

## Logs

The logs are in `~/.openducktor/logs`, or in `$OPENDUCKTOR_CONFIG_DIR/logs` if you set that variable:

- Desktop app: `openducktor-electron-YYYY-MM-DD.log`
- Web runner: `openducktor-web-YYYY-MM-DD.log`

## Documentation

User guides are at [doc.openducktor.dev](https://doc.openducktor.dev/). Their source is in [apps/docs-website](apps/docs-website/README.md).

Developer documentation:

- [docs/README.md](docs/README.md)
- [docs/architecture-overview.md](docs/architecture-overview.md)
- [docs/runtime-integration-guide.md](docs/runtime-integration-guide.md)
- [docs/host-database.md](docs/host-database.md)
- [docs/web-runner.md](docs/web-runner.md)
- [docs/task-workflow-status-model.md](docs/task-workflow-status-model.md)

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, build, and test the project. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## License

Apache License 2.0. See [LICENSE](LICENSE).
