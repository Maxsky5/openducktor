# Documentation guide

Use this index to find the document for your task.

## Start here

- Read [the project README](../README.md) for the product summary, quick install commands, and contribution links.
- Read [the user documentation](https://doc.openducktor.dev/) for user guides. Its source and publication rules are in [the docs website guide](../apps/docs-website/README.md).
- Read [the installation guide](installation.md) for install methods, requirements, and update steps.
- Read [the architecture overview](architecture-overview.md) before you change a cross-package data flow or ownership boundary.
- Read [the Effect guide](effect.md) before you change a host port, service, adapter, lifecycle, or typed error.
- Read [the runtime integration guide](runtime-integration-guide.md) before you add a runtime or change runtime capabilities, sessions, history, approvals, prompts, or catalogs.
- Read [the CLI and tool discovery guide](cli-tool-discovery.md) before you add a CLI tool or change how a shell finds one.
- Read [the frontend guidelines](frontend-guidelines.md) before you change frontend state, forms, components, or themes.
- Read [the frontend core](architecture-overview.md#frontend-core) before you change `packages/frontend-core` or how a client reaches the host.
- Read [the TanStack Query cache strategy](tanstack-query-cache-strategy.md) before you add or change a frontend read from the host or backend.
- Read [the testing guide](testing.md) before you add or change tests.

## Task workflow

- [Task status model](task-workflow-status-model.md) defines task statuses, issue types, and workflow artifact ownership.
- [Task artifacts](task-artifacts.md) defines saved outputs, file management, previews, isolation, lifecycle rules, and upgrade requirements.
- [Task actions](task-workflow-actions.md) defines action IDs and their effects.
- [Workspace Session pull requests](workspace-session-pull-requests.md) defines how the pull request sync links, refreshes, and archives sessions.
- [Task transition matrix](task-workflow-transition-matrix.md) defines allowed transitions and guards.
- [Task description Markdown](task-description-markdown.md) defines task Markdown, image assets, and agent access.

## Runtimes and tools

- [Agent orchestrator module map](agent-orchestrator-module-map.md) maps frontend agent orchestration code and ownership.
- [External MCP](external-mcp.md) defines package use, host bridge startup, workspace scope, and public task tools.
- [Workflows MCP server](workflows-mcp.md) defines the `openducktor_workflows` server of the `Workflow designer` role, its tools, session binding, caller check, and approvals.
- [Interactive terminal architecture](interactive-terminal-architecture.md) defines terminal ownership, transport, replay, and cleanup.
- [Remote host protocol](remote-host-protocol.md) defines Electron and web enablement, discovery, compatibility, native transport, and recovery.
- [Remote protocol versioning](remote-protocol-versioning.md) defines which host changes need a new remote protocol version, and how clients read newer host data.
- [Mobile app](../apps/mobile/README.md) defines the iOS and Android client architecture, setup, commands, native dependencies, tests, and release.
- [Browser tabs](browser-tabs.md) defines browser tab ownership, engines, the CDP proxy, agent tools, annotations, and security.
- [Inline Git diff comments](inline-git-diff-comments.md) defines comment owners, send rules, and diff validation.
- [Chat citations](chat-citations.md) defines cited passages, their storage, and the message block.
- [Pending item storage](pending-item-storage.md) defines the saving rules of pending send items.
- [HTML previews](html-previews.md) defines publication, transcript rows, isolation, failure behavior, and client delivery.
- [Web runner](web-runner.md) defines the local browser runner and its release package.
- [Architecture decision records](adr/) record accepted and superseded technical decisions.

## Security and maintenance

- [Host database](host-database.md) defines shared storage, upgrade, backup, and recovery.

- [MCP runtime security](mcp-runtime-security.md) defines the allowed MCP transport and threat assumptions.
- [Dependency hygiene](dependency-hygiene.md) defines dependency checks and update rules.
- [Build and packaging](build-and-packaging.md) describes bundles, runtime dependencies, size measurements, and package checks.
- [Performance audits](performance-audits.md) explains how to diagnose CPU, memory, and response-time issues and verify fixes in Electron and the browser runner.
- [Release process](release-process.md) defines desktop, mobile, web, MCP, and Homebrew releases.
