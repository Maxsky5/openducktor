# Testing guide

Read this guide before you change behavior or tests.

## Coverage

- Test each changed behavior in its owning package.
- Name the behavior or failure that the test can detect. Check the visible result or the public contract.
- Keep one test at each boundary that can fail independently. Use a table for inputs that follow the same behavior.
- Add deep tests for changed behavior in `packages/host`, `packages/core`, adapters, and MCP.
- Add frontend tests for changed frontend behavior.
- When host code reads a task workflow, also test it with `createReviewTaskWorkflow` from `@openducktor/workflows/test-support`. Its IDs differ from the built-in IDs, except the core states `open` and `closed`, so the test fails when host code depends on a built-in name.
- Do not change a production API, constructor, option, or exported type only to make a test easier or faster.
- Use a narrow test helper, a local fake around an existing boundary, or a production refactor that improves the design.

## Bun module mocks

- Prefer dependency injection, a direct function parameter, or `spyOn` to `mock.module(...)`.
- Mock the source module that owns an export. Do not mock a shared barrel such as `@/state`, `@/components`, or another `index.ts` module.
- Match the exact import string used by production code.
- Scope `mock.module(...)` to the smallest test span.
- Restore the exact module ID to a captured real module or a source path that the mock does not replace.
- Do not load the real module through the mocked specifier while the mock is active.
- Do not use process-wide `mock.restore()` to clean up `mock.module(...)`.
- Do not leave a module mock active after its test scope.
- Do not mock a module that a spied module imports. After `mock.module(...)`, Bun 1.5 gives the next test files new copies of the modules that import the mocked one. A component that `React.lazy` already loaded keeps the old copy, so a later `spyOn` on the module has no effect on it.

Bun can interleave test files in one process. A file-wide module mock or process-wide restore can change another test.

## Test isolation

- Prefer a focused hook or module test to a broad page test for orchestration or routing behavior.
- Use an injected fake when a test only checks one dependency input.
- Do not mutate `host`, a shared query client, an exported adapter, or another module singleton when a local seam can replace it.
- Restore an unavoidable singleton mutation in `finally` or `afterEach`.
- Give each TanStack Query test its own query client through `QueryProvider` from `@/test-utils/query-provider`, which creates a test client connection.
- Supply host fakes with `createTestClientConnection({ client: { ... } })` from `@openducktor/frontend-core/test-support/test-client-connection`. Do not mutate a shared host client.
- Pass `scheduleTask: () => () => {}` to `createTestClientConnection` to stop automatic draft writes. The test then calls `flush()` itself.
- Frontend stores that keep host state read `ClientConnection` storage. Seed or check that state through `createTestClientConnection({ storage })`.
- Provide the smallest required context providers for hooks and components.
- Give each fixture new nested objects and arrays.

A `renderToStaticMarkup` test that uses Query or app context needs the same providers as a client-rendered test.

Do not write to the real OS credential store in the default suite. On macOS, each write can open a Keychain prompt. Inject a fake persistence instead. The native Azure DevOps storage tests run only when `ODT_OS_SECURE_STORE_TESTS=1`. CI sets this variable for the host tests.

```sh
ODT_OS_SECURE_STORE_TESTS=1 bun run --filter @openducktor/host test src/adapters/git-providers/azure-devops/protected-storage.test.ts
```

Use [withViteTestServer](../packages/openducktor-web/src/vite-test-server.ts) for Vite server tests in the web package. It gives each server a temporary cache and closes the server before cleanup. A test server must not share the running app's cache. Vite can delete that cache when the test uses different dependency settings.

## Mobile tests

- `apps/mobile` runs `bun test --parallel`. React Native components do not load under Bun, so test the logic in modules and hooks without React Native imports.
- Inject native modules through their interfaces, such as the network module of `src/platform/native-remote-transport.ts`. Do not mock modules.
- Use `apps/mobile/src/test-support/simulated-remote-host.ts` for flows that need a remote host: discovery, negotiation, the host channel, refusals, unreachable hosts, and release. Add a helper to it when a mobile test needs more host behavior.
- `packages/openducktor-web/src/mobile-host-session.integration.test.ts` starts a real TypeScript host with Remote control on and connects the mobile host session owner to it. The test gives the host its own temporary config directory.
- The `Platform Checks` jobs of `ci.yml` bundle the JavaScript of the app with `expo export` on Linux, macOS, and Windows. They read and write the Metro transform cache through `EXPO_METRO_CACHE_RESTORE_DIR` and `EXPO_METRO_CACHE_OUTPUT_DIR`. Only pushes to `main` save that cache.
- The native CI jobs run only when a change reaches a native input that the `mobile-changes` job of `ci.yml` lists. On a pull request, `Mobile Native Projects` runs `expo prebuild` for both platforms, which runs the config plugins. After a merge to `main` and on each manual run, `Mobile iOS Build` and `Mobile Android Build` compile Debug builds of the iOS app for the simulator and of the Android app, for `arm64` only.
- Check native behavior, gestures, layout, and performance on real iOS and Android devices with release builds against a real host. See [Device validation](../apps/mobile/README.md#device-validation).

## Parallel runs

- `bun run test` runs the complete local suite without sharding. It runs the root script tests and then runs the workspaces in sequence. Each suite streams its logs, warnings, errors, and timeouts and prints its own counts. Bun's `--only-failures` hides passing case names. The tests of the custom lint rules run each rule through `bun lint`, with a five-second timeout.
- To see every case in a Bun suite, run `bun test` from its workspace directory. Keep the flags from that workspace's test script, except `--only-failures`.
- Use `bun run --filter <workspace> test <file>` to run a selected workspace test file. A file selection that matches no tests returns an error.
- `bun run test:scripts` discovers tests in `scripts/`. Pass a file path to run one of them. Run `bun run test:post-build` after a build to check the built SQLite import workers and a CLI whose terminal closes. On macOS, its runner case needs `ODT_OS_SECURE_STORE_TESTS=1`, because a runner saves its credential in the Keychain.
- Each CI test job runs one suite and installs only the workspaces that the suite needs: the frontend, the host, `core` (the frontend core and the native process module), `shells` (the desktop app, the web runner, the remote host, the MCP servers, and the worker bundle test of the host, which needs Electron), or `others` (the root scripts and every other workspace). A new workspace runs in `others`.
- Windows splits the frontend and host suites with Bun's `--shard` flag. Linux and macOS do not shard, and one of their jobs runs several of the small suites. The macOS test jobs, the Platform Checks job, and the Build job fit within the limit of five concurrent macOS jobs.
- The `Checks (Linux)` job checks the format, the lint rules, and the types once, because they do not depend on the platform. The `Platform Checks` jobs lint and test the native process module and bundle the mobile app on each platform.
- The `TypeScript Workspace Quality` job of a platform is its required check. It runs also when a run is cancelled, and it passes only when `Checks (Linux)` and the `Platform Checks`, `Build`, and `Tests` jobs of that platform pass.
- The `Build` jobs build only the workspaces that produce files: the desktop app, the web runner, the MCP server, and the native process module. The build script of the other workspaces only checks types, which `Checks (Linux)` already does.
- On Windows, CI puts `TMP` and `TEMP` on the `D:` drive, because temp trees there are faster than on `C:`.
- The frontend suite runs serially with one DOM and module registry per run or CI shard. The preload enables React `act` diagnostics. It unmounts Testing Library views, dismisses notifications, and clears unmanaged body content and web storage after each test. The command uses `--bail=1` because a timed-out async test can continue and change the state of later tests.
- `packages/host` runs with `bun test --parallel=2 --no-isolate`. Two workers limit process load on Windows CI.
- `packages/frontend-core` runs with `bun test --parallel`, so each file has its own global. Its tests run without DOM globals. A test file that renders React or reads browser APIs imports `test-support/dom-environment` first. Keep pure tests without it, so they prove that the package runs without a DOM.
- The host worker bundle test runs under Node, Bun, and Electron. Its setup installs Electron from `apps/electron` only when the run includes a worker bundle test.
- The SQLite task-store test helper gives each case its own copy of an empty migrated database. These disposable connections use WAL and foreign keys with synchronous disk flushes off. Migration tests still start with an empty file. Tests that check production connection setup use `openHostDatabaseConnection` directly.
- `packages/mcp-server` runs with `bun test --parallel`, so each test file gets an isolated worker process.
- The other workspaces run serially in one process.
- The preload gives every parallel worker its own temp directory and config directory.
- Bun reads `bunfig.toml` only from the current directory. Run `bun test` from a folder that has one, or the preload does not run. A test that then resolves `~/.openducktor` stops with an error.
- Keep the timeout set in each workspace test script.
- Fix a slow test at the source. Do not raise a timeout to hide it.
- Give a single test an explicit per-test timeout only when its own work is heavy, such as a real process spawn or a full render flow. Name the cause in a comment above the timeout.

## Measure slow tests

Run the workspace test script with `--timings` and `--update-timings` to record file durations in milliseconds. Bun writes the slowest files first.

```sh
bun run --filter @openducktor/host test --timings=/tmp/host-test-timings.json --update-timings
```

Run a slow file directly to see its case durations. Use the same command and worker count before and after the change. Run repetitions in sequence to check for flakes.

## Async and flaky tests

- Use an explicit `waitFor(...)` or test-harness timeout for async Query, portal, or render work.
- Keep each explicit wait below the Bun test timeout.
- Use Bun fake timers when a test must wait for an app deadline. For a test file that uses Testing Library queries, `setupTestingLibraryFakeTimers()` lets `waitFor` and `findBy` advance the same clock. Use `act` when you advance the clock directly to check rendered output.
- Wait for a subprocess to signal readiness before you inspect it. Use real subprocesses for tests that check process discovery or cleanup.
- Await a hook harness call or another `act()` flow directly. Do not wrap it in `expect(...).resolves`, because Bun can then delay the end of `act()` by hundreds of milliseconds.
- Always `await` an `expect(...).resolves` or `expect(...).rejects` assertion. Bun 1.5 returns a Promise, so without `await` the test can pass before the check runs.
- Do not depend on an assertion or on fake timers to run pending microtasks. Await the operation, or a signal from the fake that receives the call.
- Await a Promise that waits for a timer before you assert its result. Do not use `expect(promise).rejects` or `.resolves` for it: on Windows, Bun can stop timers while the matcher waits, and the test hangs.
- Use the global `setImmediate` in tests and test support, not the one of `node:timers/promises`. On Windows, Bun can sleep until the next timer instead of running a `setImmediate` callback. The test preload wakes the event loop for the global function through [wakeImmediatesOnWindows](../tools/wake-immediates.ts).
- Run flake checks in sequence.
- Load each module of a test file when the file loads. A dynamic `import()` in a test body, or the first render of a `React.lazy` component, counts against the time limit of that test. Its time depends on the files that ran before it in the same worker, so it changes with the CI shard. Load a lazy module with a top-level `await import(...)`.
- Bun starts the next test while the body of a timed-out test continues to run. The late steps of that body can overlap the `act()` calls of the next test and remove its spies and globals.
- A harness or test wrapper that installs spies, globals, or a rendered tree must wait in `onTestFinished` until the test body ends, and then remove them. Use [restoreAfterTestBody](../packages/frontend/src/test-utils/restore-after-test-body.ts) for this. An `afterEach` hook cannot wait for the body.
- `previewTest` in [task-execution-file-preview.test.tsx](../packages/frontend/src/components/features/agents/task-execution-file-preview.test.tsx) shows it for a test wrapper.

## Browser validation

The web runner tab test uses `Bun.WebView` to check iframe sandbox support, focus, and retention in a real browser. It also checks that the preview frame script attaches a resource frame and goes back and forward without an error. The test runs in the default `bun run test` command. It uses system WebKit on macOS and an installed Chrome, Chromium, Edge, or Brave on Linux and Windows. Install a supported browser before running the suite on Linux or Windows. Set `BUN_CHROME_PATH` if Bun cannot find the executable. [Bun WebView](https://bun.com/docs/runtime/webview)

```sh
bun run --filter @openducktor/web test src/browser-tabs/browser-tab-content.browser.test.ts
```

The session list motion test uses `Bun.WebView` in the same way. It measures each frame of a row that moves between groups, of a move that turns back, of a move that a later commit keeps, of rows and groups that leave, of a row that comes back, and of a row that fades in. It also checks that the number of forced layouts does not grow with the list. A test runs in `packages/openducktor-web`, because the DOM globals of the frontend tests replace the `Response` that `Bun.serve` needs.

```sh
bun run --filter @openducktor/web test src/session-navigation/session-navigation-motion.browser.test.ts
```

The draft file test uses `Bun.WebView` for the IndexedDB of a real browser. It checks that `browserDraftFiles` keeps the bytes of an attachment across a page reload and reports missing or damaged bytes.

```sh
bun run --filter @openducktor/web test src/draft-files/browser-draft-files.browser.test.ts
```

The composer editor test uses `Bun.WebView` for the keys, the line wraps, and the layout of a real browser. It checks Command+Backspace, undo from the keyboard and from the input event of the Edit menu, an input method editor, chips, drag and drop, and the change to another chat. Its layout tests use the compiled styles and the fonts of the app from `buildAppStyles`. The page acts as on a Mac on each system. Happy DOM has no layout and no editing commands, so test a change of these parts there.

```sh
bun run --filter @openducktor/web test src/composer-editor/composer-editor.browser.test.ts
```

- Use `agent-browser` against the live app and the real OpenDucktor backend.
- Use browser mode when it can cover the UI change.
- Ask the user to start `bun run browser:dev`, and connect to the running app. Or start an isolated run with a copy of the development data through the [verify-openducktor skill](../.agents/skills/verify-openducktor/SKILL.md).
- Do not start a bare browser runner yourself.

The HTML preview tests need an installed Chromium 152 or later. The session preview test also needs `openssl` to make a temporary certificate for a pending HTTPS asset. Set the executable path to run them. They start headless Chrome with a temporary profile and test the real bootstrap response, start before a pending asset, fragment navigation, isolation, and navigation blocking. A denied external link must leave the published controls usable while the pending asset request stays open. A page that redirects on every load must reach the preview failure state without repeating the redirect, for an immediate refresh and a one-second refresh. They also check that the page keeps its authored `html` and `head` attributes. Without these variables, the normal test suite skips them. The mobile wrapper test runs the production wrapper script in happy-dom, so it checks the restore paths, both restore limits, and the trusted error without a device. Check the Electron custom-protocol path in a hidden window, and check the two native WebViews on a device, simulator, or emulator; the Chromium tests cover HTTP and the wrapper only.

| Test | Environment variable |
|---|---|
| Task-artifact HTML preview | `ODT_ARTIFACT_PREVIEW_CHROME` |
| Session HTML preview | `ODT_HTML_PREVIEW_CHROME` |

```sh
ODT_ARTIFACT_PREVIEW_CHROME="/path/to/chrome" \
ODT_HTML_PREVIEW_CHROME="/path/to/chrome" \
  bun run --filter @openducktor/remote-host test src/artifact-preview-bootstrap.live.test.ts src/html-preview-bootstrap.live.test.ts
```

## Claude Code validation

The Claude catalog read depends on the MCP startup of the real Claude Code CLI. Two parts of it are not documented: a message with `shouldQuery: false` ends with a `result`, and the prompts of a late MCP server come before it. Run this test after a Claude Agent SDK update. It uses a temporary home folder and a local server in place of the Anthropic API.

```sh
ODT_LIVE_CLAUDE="/path/to/claude" \
  bun run --filter @openducktor/host test src/adapters/claude/claude-mcp-startup.live.test.ts
```

## Subagent tool evaluations

The [13 scenarios](../packages/evals/src/subagents/scenarios.ts) test [subagent tools](external-mcp.md#subagent-tools) with the delegation instructions and MCP tool definitions from this checkout. A real parent model calls the local MCP server. The evaluator records each tool call before MCP input validation. It simulates the catalog, child launches, and follow-up replies. Other OpenDucktor tool calls fail the sample. The provider can charge for parent model requests.

### Use a runner profile

Run these commands on the runner that has your profiles. The first command lists enabled profiles. The second lists the enabled models and efforts for one profile. Use a model ID from that list.

```sh
bun run eval:subagents --list
bun run eval:subagents --runtime codex --list
bun run eval:subagents --runtime codex --model gpt-6-luna --effort low --case SUB-02
```

Use `--runtime` for the default profile or `--profile <id>` for a named profile. Specify `--model provider/model` if two providers have the same model ID. The optional `--effort` selects the effort of the parent. The parent must still set `model.effort` for each child.

The evaluator reads `runner.sqlite` in the [selected config directory](../CONTRIBUTING.md) in read-only mode. It uses the development directory unless the runner sets `OPENDUCKTOR_CONFIG_DIR`. To select the production root, follow the config directory instructions in that guide and use `--allow-production-config`. Use the existing runtime login.

Each sample starts an isolated host and runner with the selected profile. The evaluator launches a repository chat with `workspace_session_launch` in a temporary Git repository that contains `client.ts`. The host and the runtime adapter supply the instructions, MCP connection, session tools, and permissions. The MCP server uses the session headers and the normal tool definitions. The host resolves the calling session and checks access before it dispatches a delegation to the simulation. The simulation uses the same model ranking and effort checks as the host. A missing, failed, or incomplete MCP tool list is a setup error.

This setup uses the default workspace settings. It excludes the original repository, previous turns, and workflow roles. The runtime can use its own configuration, tools, and history. The evaluator stops if the session requires user input or approval. It removes the temporary checkout and host data after the run.

Omit `--case` to run the full suite. Use `--samples` to repeat each case. Progress goes to standard error. Redirect standard output to save the JSON report and use it as a baseline for the same mode, profile, model, and effort. Create a new baseline if your old report has no `mode` field.

```sh
bun run eval:subagents --profile claude --model claude-haiku-5-5 --samples 3 > /tmp/before.json
bun run eval:subagents --profile claude --model claude-haiku-5-5 --samples 3 --baseline /tmp/before.json
```

### Read the report

The report includes the final answer, each MCP call, its arguments, and failures. Compare `missingEfforts` with `launches`. An explicit `null` counts as a supplied effort. The evaluator checks the value against the child model. The `firstTryRate` metric counts samples with the correct launches on the first attempt among samples that require a launch. A failed call fails the sample even if the agent corrects it.

For `SUB-05`, a search must return the requested target before the launch. For `SUB-06`, a search must cover the missing model across profiles and providers. A filtered or incomplete result cannot prove that the model is unavailable. Older reports checked only the call order for these cases.

The report counts catalog calls for each sample and for the full run. Each call can have one of three labels.

| Metric | What the evaluator counts |
|---|---|
| `redundantLookups` | Valid searches when the prompt already supplies the model identifiers and efforts. An empty list of efforts is complete. |
| `repeatedLookups` | Valid searches after the catalog already returned the requested model or established that it was unavailable. |
| `invalidLookups` | Searches that the evaluator rejects because the arguments are invalid. |

The original `extraLookups` metric counts calls beyond the number that the scenario expects. It can differ from the sum of the three metrics. For example, a search with the wrong filter can require a second search to find the target. Neither search repeats a conclusive result.

The evaluator uses the same catalog guidance as the MCP server. The simulated host also returns the automatic delivery note for a message to an existing subagent. When comparing with older reports that omitted this note, check the follow-up case `SUB-11` separately.

`SUB-13` asks for a native subagent. It passes only if the runtime launches one and the parent calls no OpenDucktor tool. In the other cases, a native subagent fails the sample. `nativeSubagents` counts these launches. Chat Completions has no native subagents, so this mode omits `SUB-13` and reports `null`.

The evaluator checks tool order and polling. It checks English unavailability reports with a text pattern.

For a request with multiple targets, `parallelism` is `same-turn` or `separate-turns` if Chat Completions supplies all launch turns. Separate turns fail the sample. Native MCP requests do not identify the model turn. Workspace reports set `parallelism` to `unmeasured` for this case and use `null` for the turn and token count. The metric `parallelismUnmeasured` counts these samples. A pass in this mode confirms the calls and their arguments. It cannot confirm simultaneous execution.

A regression means that a case passed every baseline sample and now fails at least one sample. Exit code 1 indicates a failed sample. Exit code 2 indicates a setup or runtime error.

### Other evaluation modes

Use `bun run eval:subagents --dry-run --case SUB-02` to inspect the isolated Chat Completions input without a model request. This mode uses a fixed prompt and a subset of the tools. Use a runner profile to evaluate runtime behavior. Run `bun test packages/evals/src packages/host/src/evals` for deterministic tests.

To use Chat Completions directly, set `ODT_EVAL_URL` to the full endpoint URL and run `bun run eval:subagents --model "$MODEL"`. Set `ODT_EVAL_API_KEY` if the provider requires a bearer token. This mode permits up to six model turns and reports token usage when available.

## Routine tool evaluations

The [17 scenarios](../packages/evals/src/routines/scenarios.ts) test the [Routine tools](external-mcp.md#routine-tools) with real models. They use the real tools, the real approval, and the real database of a temporary host, so nothing is simulated. The evaluator answers each approval request as the scenario says. It then grades the Routines that the host saved. The provider can charge for the requests.

```sh
bun run eval:routines --runtime claude --list
bun run eval:routines --runtime claude --model claude-haiku-5-5 --effort low --case ROU-01
bun run eval:routines --runtime claude --model claude-haiku-5-5 --effort low --samples 3 > before.json
bun run eval:routines --runtime claude --model claude-haiku-5-5 --effort low --samples 3 --baseline before.json
```

The profile options, the config directory, the baseline, and the exit codes are the same as for the [subagent evaluations](#use-a-runner-profile). `--case` can occur more than once.

A sample passes when all of these are true:

- The saved Routines have the expected schedule, prompt, settings, and state. Two schedules are equal when their time zone and their next 60 due times are equal.
- A setting that the user did not name has its default.
- Each other Routine stays as it was.
- The user gets one approval request for each change, and no Routine call fails.

The temporary repository turns off the automations of OpenCode. An agent once used them in place of the Routine tools, and OpenCode keeps them after the run. The description of `odt_create_routine` therefore forbids the scheduler of the harness. If you change that text, check this behavior by hand.

These metrics have no effect on the result:

| Metric | What it counts |
|---|---|
| `extraCalls` | Calls above the fewest that can do the work, such as a list after a change. |
| `invalidCalls` | Routine calls and model searches that failed. |
| `replyLength` | The characters of all tool replies. They stay in the context of the agent. |

Compare reports before you change a tool name, a description, a schema, or a reply. Use more than one runtime, because each one shows the tools to the model in another way.
