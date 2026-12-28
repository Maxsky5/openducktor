# Terminal architecture

The shared host terminal engine owns each byte stream, headless screen, replay window, attachment, and output limit. Each terminal session uses a PTY producer that owns its native process. The renderer owns xterm and tab display state.

The PTY handle implements `TerminalProducerHandle` for output pause, resume, and termination, and `TerminalPtyHandle` for input, native resize, and child-process inspection. All terminals are interactive.

The terminal layer of each session panel loads the shared viewport through `React.lazy`. The transport remains outside the loading boundary. The viewport attaches to the host when it mounts.

The app does not store terminal sessions, tabs, or transcripts in settings or SQLite. After a renderer reload, the UI finds terminals that still belong to the same host and attaches again. Host shutdown stops and forgets them.

## Ownership and transport

- `packages/contracts` defines commands, summaries, typed failures, and the binary protocol. A frame has a four-byte big-endian JSON header length, the JSON header, and an optional binary body.
- `packages/host` owns IDs, launch rules, limits, in-memory sessions, output replay, byte order, flow control, titles, and cleanup. PTY adapters implement `TerminalPtyPort`.
- Electron uses the shared `node-pty` adapter over a dedicated preload IPC bridge.
- The Node web runner uses the same `node-pty` adapter over one authenticated WebSocket. It checks origin and requires the `openducktor-terminal.v3` subprotocol.
- `packages/frontend-core/src/terminals` owns the terminal bridge contract, the remote terminal bridge, the collection hook, the tab presentation state, the transport controller and pool, the output sequencer, and the keyboard, link, and URL rules. A transport lease shares one controller and one connection per terminal bridge across terminal views. The last lease closes the connection. The task and Workspace Session views supply their owner and requested start directory.
- `packages/frontend/src/features/terminals` owns the desktop terminal tabs, terminal layer, close dialog, and xterm renderer.
- `apps/mobile/src/features/terminals` owns the mobile Terminals views. Its isolated page draws xterm.js and reports consumed output, input, and grid changes. React Native owns the socket, attachment, acknowledgements, and recovery through the shared transport controller.
- `packages/frontend/src/features/session-panels` owns the panel, position, order, and selection of each terminal tab, and the visibility of the bottom panel. See [Terminal tabs in session panels](#terminal-tabs-in-session-panels).

Create, run action, list, close, restart, and path setup use host commands. Input, resize, attach, detach, ACK, output, lifecycle, and title use terminal frames. Electron and web share the host PTY adapter and use separate transports.

## Discover terminals

The frontend uses an owner-scoped TanStack Query read to discover host terminals. Opening an empty bottom panel starts a terminal only after discovery succeeds and the bottom panel is still empty. New terminals and action runs use one start rule. They stay disabled while initial discovery runs or discovery fails, while another terminal starts, and when the owner has 8 terminals. The control shows the reason.

An open request made during discovery waits for that result and creates at most one terminal. Discovery failure, a terminal in the bottom panel, closing the bottom panel, or switching owners cancels the request. Later refreshes do not create terminals without a new open request. The current scope shows loading or empty feedback while other scopes keep their viewports mounted.

Each terminal summary has `startedBy`. The value is `user` for a shell or an action that the user starts, and `host` for a terminal that OpenDucktor starts without a user request, such as a worktree-creation action. Until the user opens or closes the bottom panel for an owner, the bottom panel opens when it holds a terminal that the user started. A `host` terminal stays in the tab list and does not open the bottom panel. When the user opens the bottom panel, the tab shows the retained output.

Discovery failure appears in the bottom panel, and in any panel that shows a terminal tab, with `Retry terminal discovery`. Retry refetches the owner query. A failed refresh keeps existing tabs and their mounted viewports. Discovery does not poll or retry automatically. The live terminal transport feeds owner-scoped list snapshots, summary changes, and removals into the same query cache. Terminal IDs are local to a runner, so each list query key, list subscription, and attachment names the runner of its owner. Two runners never share a list entry or an attachment. Each observer has a transient subscription ID. Reconnect replaces its snapshot, and disconnect releases its host observer. List observation does not attach to output. A background refresh keeps ready rows and creation controls usable.

## Terminal tabs in session panels

A terminal tab can be in the right panel or the bottom panel of a task or Workspace Session. The panel layout gives each terminal tab its panel and position. A terminal that has no position, such as a terminal found again after a renderer reload, opens at the end of the bottom panel.

`useTerminals` starts a terminal and returns its tab ID at once, so the panel controller can place the tab in the same update. A repository action opens a new tab at the end of the bottom panel and shows the bottom panel.

A move from one panel to the other mounts the viewport again in the target panel. The transport detaches and attaches again, and the host screen restore brings back the output. No DOM node moves between panels. The limits of [Attach and replay](#attach-and-replay) apply to each move.

Each panel keeps the viewports of all mounted owners that it holds, so an owner switch does not mount a viewport again. Only the terminals of the selected owner show. A hidden viewport takes no output after its first screen, as [Attach and replay](#attach-and-replay) describes. The right panel unmounts its viewports while it is hidden. Terminal tabs in both panels count toward the limit of 8 terminals for an owner.

## Start a terminal

A confirmed create includes the complete scoped list and its host metadata revision. The shared query cache applies it before the pending tab becomes ready, then binds that tab to the newest cached summary. A screen that mounts after the reply keeps the returned tab ID. Newer title, lifecycle, or removal events remain authoritative when the create reply arrives late. Older buffered snapshots cannot remove the new tab. The start handler checks shared pending state so a repeated header callback cannot send another create.

The host lists a new terminal before it sends the create reply. While a start waits for its reply, the pending tab stands for each new user terminal of the list, so the new terminal gets no second tab. Host-started terminals get their tabs at once. When the start succeeds, fails, or is cancelled, the client syncs the list again, and each other new user terminal gets its own tab. A title or lifecycle event that repeats the shown value keeps the tab list.

`workingDir` is required. For a task or Workspace Session, the host reads the current target and checks that the requested directory matches it. The host starts in the saved target, checks that it is an accessible directory, and saves the canonical path as `initialWorkingDir`. For a terminal with no owner, the host starts in the requested directory. Later `cd` commands do not change `initialWorkingDir`.

The host resolves one user environment during startup. On Unix, it uses a login-style `argv0` and interactive login command flags to run the account shell without a PTY. It uses `-ilc` for common shells and `-ic` for csh and tcsh because those shells reject `-ilc`. Runtime starts, tool discovery, Git, and terminals read the current result when they start a child process. A forced runtime check from Diagnostics runs the probe again. See [CLI tool discovery](cli-tool-discovery.md#host-startup). Windows keeps its normalized inherited environment. A failed POSIX probe produces a typed startup diagnostic instead of silently using the GUI `PATH`, and new runtime starts fail before they create a child process.

The host selects the terminal shell, arguments, and clean child environment. The renderer cannot choose an executable, arguments, or environment variables. On Unix, use the login shell from the user account. If it is not available, use the `SHELL` environment variable. Run the shell with `-l` on the PTY, `TERM=xterm-256color`, and `COLORTERM=truecolor`. Shell startup lines that test for a real tty can change the terminal environment after launch, so their result can differ from the probe result.

A terminal can have no owner, a task owner with `repoPath` and `taskId`, or a Workspace Session owner with `workspaceId` and `sessionId`. The host uses this context for lists, limits, and cleanup. It does not restrict file access inside the shell.

For a Workspace Session terminal, the host reads the active session record before launch. It checks the saved repository root or registered worktree and starts the shell in that saved directory. The request must name the same repository and canonical working directory. A missing, archived, or removed session target fails before launch.

A new session draft uses the Workspace Session owner before its record exists. The draft ID is the ID of its future session, so its terminals stay with the session and no command restarts. The client sends `draft: true` with `terminal_create`. The host then needs no session record. It accepts the repository checkout or a registered worktree of the workspace, and it refuses each other folder and an archived session. The rule also covers a request that arrives just after the session is saved.

`workspace_session_draft_release` ends the terminals and the browser tabs of a draft that goes away without a session. It takes the cleanup lease of the owner, so it waits for pending starts. It fails when a terminal or a page cannot close. For the ID of a saved session, it closes nothing and returns `false`. The server runs the launch of a draft. While a launch reserves the ID, the server returns at once and sends the release to the runner after the launch ends. A failed start thus closes the tools, and a saved session keeps them.

`workspace_session_draft_busy_terminals` returns the IDs of the draft terminals that run a command. It uses the check of a normal close, so it finds a command that the shell integration reports, such as `read`, and the child process of a shell without shell integration. Discard and a workspace switch read it before their question. When the read fails, the draft stays.

For a task terminal, the host requires a task ID that names one directory. It reads the current task worktree and checks that Git still registers it under the requested repository. It rejects a missing worktree or a requested directory outside that worktree. The host starts the shell in the resolved worktree directory.

The first title is the canonical start directory. The host then reads bounded OSC 0 and OSC 2 title codes without changing PTY output. It cleans and stores the latest title, then sends it in snapshots and title events.

## Run a command terminal

A command terminal runs commands, then leaves an interactive shell under the same terminal ID, byte stream, and headless screen. The terminal module exposes it through `TerminalCommandService` in `terminal-command.ts`. The terminal module does not read repository settings and does not know about actions.

`startCommand` resolves the owner target as `terminal_create` does. `startCommandInPreparedTarget` starts in a target that the caller already validated, because a new workspace session has no saved record yet. Each request has a label, one or more command lines, and a `startedBy` value. A prepared target can go over the limit of 8 terminals of its session, because a draft can already have 8 terminals when its session starts in a new worktree. The limit of the host still applies.

For zsh, the host sends each original command line through ZLE after an authenticated ready marker. It waits up to 10 seconds and rejects a prompt that contains text. zsh owns execution, history, and cursor movement. The host sends no subshell, `eval`, status check, or directory command. It sends the next Action line only after success. Failure, Ctrl+C, or Restart stops the remaining lines. Directory and environment changes stay in the shell. `exec`, `exit`, and `logout` have their normal shell effects.

Other supported shells keep the command-process flow:

1. The command phase runs all command lines in one process of the account shell. The terminal shows the lines before the phase starts.
2. When the command process exits with any code or signal, the host records the command result and the last 20 screen lines.
3. The host then starts the normal shell launch, with shell integration, at the current grid. The user continues in this shell.

When the terminal closes or its process fails before the command ends, the result is `closed` or `failed`. The `failed` result has the process error. Both results have the last 20 lines of parsed output.

The command owner receives the initial command result through `StartedCommandTerminal.result` and `onResult`. It observes settlement even when its startup caller has left. Terminal summaries do not carry the result, so list frames stay small. `TerminalSummary.initialCommandResult` stays optional only so that current clients accept lists from older hosts. Startup traces show each action, its result, and its available output without opening a terminal panel. A non-waiting action can finish after startup is ready; its result remains visible in the trace.

The terminal view does not show the command result. A non-zero exit code, Ctrl+C, and Restart are normal shell behavior, and the terminal output already shows them.

Each visible startup output renderer has a separate read-only transport connection and replay cursor. It sends only attachment, detachment, and parsed-output acknowledgements. It sends no input or PTY resize, joins no command recovery barrier, and closes no PTY when released.

The label stays for the full terminal life. OSC titles do not replace it. During the command phase, workspace activity checks report the terminal as active, and an unconfirmed close returns `confirmation_required`. The command phase does not use the PTY rule that reports a non-zero exit before output as `spawn_failed`. The terminal `exit` reports the PTY process exit. Ctrl+C stops a foreground command and returns to the prompt when the shell remains open.

### Shell syntax

The launch environment port supplies shell and command launch settings. Only the infrastructure adapter knows the shell and its syntax.

zsh Actions require ZLE and use the shell's current options, aliases, and widgets. Authenticated start and completion markers run before user hooks. The host records the result and the last 20 screen lines. It does not change the ZLE buffer or shell history.

Other command launches use the probe flags: `-ilc`, or `-ic` for csh and tcsh. The adapter builds the script in the syntax of the shell: POSIX (sh, bash, ksh, mksh, dash, and ash), csh and tcsh, or fish. Another login shell fails with `unsupported_shell`, and no process starts.

Except for cmd, the command lines and scripts keep each line unchanged, so an inline comment or a trailing `;` keeps its shell meaning. Changes from `cd`, `export`, or `set` reach the next line. The run stops after the first line that ends with a non-zero status. For other shells, a script saves that status and exits with it. csh applies `exit` only at the end of a `-c` script, so its script skips the later lines with nested `if` blocks. The fish script uses the same nested blocks. A line that continues on the next line with `\` is not supported.

On Windows, ComSpec must be `cmd.exe`, or the command fails with `unsupported_shell`. The adapter writes the lines to a batch file and adds `if %errorlevel% neq 0 exit /b %errorlevel%` after each line. It also puts `call` before each program of a line, because a program that is a batch file, such as `npm.cmd`, ends the batch that starts it without `call`. It leaves a command unchanged when it is built into cmd, a `for` loop, or a side of a pipe, or when it holds `^`, `%%`, or `/?`, which `call` changes. A batch file in a `for` loop, or with one of these characters, still ends the run without an error. The user must write `call` in the loop, or put the command with these characters on the last line. The PTY adapter writes the file to a private temporary directory, runs `cmd.exe /d /s /c ""<path>""`, and removes the directory when the process ends. Batch syntax applies to the lines, so a `for` loop variable needs `%%`.

## Restart a running command

The Restart button in the tab header uses the activity stream to offer Restart for running zsh commands with complete input and authenticated completion hooks. Restart stays hidden if `ERR_EXIT` is enabled when the command starts. The shell reports the actual command accepted by ZLE, within the 64 KiB terminal input limit. Commands with the words `exec`, `exit`, `logout`, `set`, or `setopt` cannot restart, including when a word is an argument.

Host-started Actions cannot restart during their first run because setup can wait for that result. Later manual commands can restart.

`terminal_restart` takes the terminal ID and displayed command. It rejects stale or concurrent requests. It blocks other input during Restart. It sends Ctrl+C. It waits for authenticated line-editor readiness. Prompt hooks and the existing line-init widget finish before readiness. A populated line editor cancels the rerun and keeps its text. An error tells the user to clear that text. Restart sends only the running command line in the current directory. It does not rerun earlier Action lines.

Closing the terminal or exceeding the 10-second readiness timeout cancels the rerun. The button shows pending state. A small popover shows restart errors.

## Run an action

An action is a repository command from `RepoConfig.actions`. `terminal_run_action` takes the owner context, the requested directory, and an action ID. The repository action service in `application/actions` reads the saved action and starts a command terminal with the action name as the label and `startedBy: "user"`. Later changes to the action do not change the terminal.

Each non-blank line of the action is one command line. The service skips lines that start with `#`, because an interactive zsh runs `#` as a command.

The service returns typed errors. The `terminal_run_action` handler in `repo-action-command-handlers.ts` maps them to terminal failures:

| Error | Terminal failure code |
| --- | --- |
| `RepoActionNotFoundError` | `action_not_found` |
| `RepoActionHasNoCommandError` | `invalid_input` |

### Worktree-creation actions

The host worktree action runner starts the worktree-creation actions with `startCommandInPreparedTarget`. It runs them in list order after the copied files. Each terminal continues as a normal shell after its command, so the user can work in it. All worktree-creation actions use `startedBy: "host"`, so the bottom panel stays closed until the user opens it.

The runner waits up to 5 minutes for each waiting action. Each failure has its own tagged error with the reason and the last output lines:

| Failure | Error |
| --- | --- |
| Non-zero exit or signal | `WorktreeActionExitError` |
| Time limit | `WorktreeActionTimeoutError` |
| Terminal closed first | `WorktreeActionTerminalClosedError` |
| Terminal process failed | `WorktreeActionTerminalFailedError` |
| Terminal did not start | `WorktreeActionStartError` |

The task start, the workspace session create, and the workspace session restore prepare the new worktree in one cancellable runner operation: `worktreeStart.prepareTask`, `worktreeStart.prepareWorkspace`, or `worktreeStart.restoreWorkspace`. The operation creates the worktree, starts the worktree-creation actions, and waits for the waiting actions. It sends the startup steps as operation events. Then it sends `prepared` with the terminal IDs of the actions, or `failed` after its rollback. After that, it sends the result steps of the actions that continue in their terminals, and it ends when each started action has its result.

The run records each terminal in the same step that starts it. A failure, or a cancel before `prepared`, rolls back on the runner. Each rollback calls `stopTerminals` before it removes the new worktree. When the start fails after `prepared`, the server rolls back with one more runner operation, which stops the terminals by their IDs first. A terminal that already exited counts as stopped.

When a terminal cannot stop, the rollback keeps the worktree and branch and fails with `WorktreeKeptForRunningActionsError`. Its message tells the user to close the terminal or restart OpenDucktor, then remove the worktree and the branch. Task and workspace session rollbacks show the same message.

A task rollback runs each Git step also after an earlier step fails. When a step fails, the rollback fails with `TaskWorktreeRollbackError`, which lists each failed step. The task start adds the rollback message to the start failure and keeps both errors in the cause.

## Attach and replay

The host adds an output consumer before it sends the attachment snapshot. The snapshot has lifecycle, title, first retained byte sequence, and snapshot end sequence. The host then sends retained output followed by live output. Output byte sequences increase monotonically. Exit comes after the final output sequence.

The `node-pty` adapter sends output after a quiet period at once, such as the echo of a key. Output that arrives within 8 ms after a delivery joins the next delivery. This window is one display frame at 120 Hz. Each delivery costs a frame, a parse, and an acknowledgement in every client. A program that writes line by line thus costs one delivery per frame. Waiting output of 64 KiB goes out at once. One delivery thus stays near the node-pty read size. Host backpressure can then pause the PTY during the window. The adapter sends held output before the exit.

An exited terminal keeps its output for reading. After the exit frame, the renderer disables xterm input and sends no more input to the host. A status strip shows the exit code in a neutral style, because a non-zero exit code is normal shell behavior. A terminal problem, such as an output overflow or a protocol failure, shows in a separate warning strip above the exit code. The user can dismiss each strip. A new terminal problem shows again. The host sends its failure and the exit again on each attach, so a dismissed problem or exit status stays hidden while its text stays the same. Only the message text of a strip is a live region, so screen readers do not read its button labels.

The connection, input, and close-result notices of the web and mobile terminal views also have Dismiss. Both clients render notices with one `TerminalNoticeStrip` component each. `useDismissibleNotice` in `frontend-core/src/lib` hides a notice while its message stays the same. A new message, or the same message after the failure cleared, shows again. Dismissal does not clear the failure. The terminal model owns the transport dismissal in `transportNotice`, so every panel of the owner hides that strip together.

The discovery failure strip has Retry and Dismiss. The terminal model owns this dismissal in `discoveryNotice`, so every panel of the owner hides the strip together. A failure blocks new terminals until a discovery read succeeds. While it blocks them, the start controls show the blocked reason and Retry, also after a dismissal: the terminal card `recovery` of the New tab launcher on the desktop, and the Start section on mobile. The mobile empty-list error has no Retry of its own, because the Start section is under it.

The renderer tracks submitted bytes separately from parsed bytes. It submits contiguous output directly to xterm's ordered write queue. It does not wait for one chunk's callback before it submits the next chunk. After xterm parses a group of chunks, the renderer sends one ACK for that group's last byte sequence. On another attach, it sends the last parsed sequence so the host sends only missing output.

The renderer uses a write barrier only for screen restoration. It waits for submitted writes, resets the screen at the host grid, parses the restore payload, restores unfinished parser state, and then admits live output. A restore replaces earlier queued output from another restore generation. Output with a byte gap fails visibly. Emulator disposal stops later writes, ACKs, and restore callbacks.

The host mirrors all terminal output in a headless xterm screen with up to 2,000 scrollback rows. If the host dropped the requested bytes, it sends `screen_restore` with the current screen, retained scrollback, grid, and unfinished control state. The host trims old scrollback if the snapshot would exceed the terminal frame limit. The renderer resets xterm, applies that snapshot, and then applies later output. Output older than the retained scrollback is unavailable. OSC 8 link targets on retained rows above the viewport are not restored. Their text remains visible. During first attach, keep xterm hidden until it reaches the snapshot boundary. The restore reads xterm's current cursor, saved cursor, colors, character sets, tab stops, and scroll region. It uses one version-pinned internal xterm adapter for fields that the public serializer omits. The host drops the body of an unfinished long OSC or DCS string but keeps its parser state, so later bytes cannot appear as screen text.

The host compresses frames of 1 KiB or more that hold only output from before the attach, when the client negotiated `permessage-deflate`. These are replayed output and the restored screen of an attach. Live output, a screen that an open view gets later, and all other frames stay plain, because other people can add text to live output, and the size of a compressed frame could then show a secret in the shared compression context. The desktop listener does not accept compression. The byte limits below count the bytes before compression.

Replay, unacknowledged output, and screen parsing have byte limits. A server frame can hold up to 8 MiB. A browser input frame has a 64 KiB limit. `node-pty` can pause and resume in both apps. If a screen cannot fit in one protocol frame, attach fails with an error instead of showing a wrong screen.

When a chunk exceeds a consumer's remaining byte limit, the host retains it and later chunks. The host sends them in byte order after an ACK, even after process exit.

The host runs pause and resume in order. An ACK or detach can request resume while pause runs. The host resumes after pause finishes if output pressure has cleared.

The frontend reconnects the frame transport and attaches mounted terminals again. Each attach sends the last grid size of the terminal again, because the PTY grid can change while the terminal is detached or disconnected. The transport controller keeps that grid until the emulator is released or the terminal closes. A resize during the disconnection waits for the reconnect. The web transport waits for socket drain before it attaches another terminal after backpressure. It keeps messages in order for each terminal while other terminals can send input and ACK. A failed socket send fails the attachment. A transport loss removes attachments, not the PTY. If the host instance changes, old tabs become lost. A stale attach gets `terminal_forgotten`. Do not recreate a lost terminal.

A viewport reads its first screen while it is hidden. It thus shows at once. After that, only a shown viewport stays attached. A hidden viewport detaches and takes no output. A terminal in a hidden tab, a closed panel, or a kept session view thus costs no renderer work. Before the detach frame, the viewport sends the ACK of the output that xterm parsed. Output that xterm parses after the detach sends no ACK. The host forgets the attachment at the detach. When the viewport shows, it attaches from its last ACK. The host replays the missing bytes or restores the screen. The renderer does not parse the bytes that xterm holds already. It sends their ACK after xterm parses them. A restore that a detach cancels does not move the parsed position. A restore that a detach replaces still ends. The viewport then admits input again. Output of the earlier attachment can arrive after the new attach. The transport controller drops `output` and `screen_restore` frames of a terminal from its attach until its new `snapshot`. The new attachment replays that output. Tab titles and lifecycle follow the terminal list subscription. This subscription needs no attachment.

## Close and clean up

Before an unconfirmed close, the host checks for child processes. With no child, it closes at once. With a child, it returns `confirmation_required`. A confirmed close stops the process tree and removes the session.

The producer resumes paused output before it stops the process tree. The PTY producer waits for output to close before it reports exit.

Every program of the terminal first gets SIGTERM. An interactive Bash or Zsh ignores SIGTERM, so the host then sends SIGHUP to the shell, as when a terminal window closes. It waits until the programs have exited, because the exit of the shell sends SIGHUP to them and can cut their cleanup short. A program that replaced the shell with `exec` gets no SIGHUP, so the host first compares the command line of the root process with the one that it started. After 500 ms, SIGKILL ends each process that is left. Windows ends the process tree with `taskkill`.

If process-tree termination fails while the PTY remains live, the adapter restores the host's current output pause request. An ACK or detach during close can clear that request.

The UI hides a tab while close is pending. Mobile returns to the owner list at once. It restores the tab when confirmation is needed or close fails. A confirmed close applies the complete scoped list and its revision before it settles the tab. Older reads and buffered snapshots cannot restore the closed terminal. Confirmation keeps the ready list visible.

Task close, delete, reset, and merged-worktree cleanup take a terminal cleanup lease. They stop task terminals before worktrees, branches, or task records. A terminal failure stops later cleanup. The lease blocks a new task terminal during cleanup. It does not block terminals owned by other sessions or the global scope.

A fresh list from the same host also removes tabs that the viewport marked as lost before it received the terminal list. Tabs lost because the host restarted stay visible.

Workspace Session archive checks for an active runtime turn first and asks for Stop consent when needed. It stops an active turn. Then it releases the live agent session, also when the session is idle, so no agent process stays. It takes a lease for that workspace and session pair, waits for pending starts, and stops only that session's terminals before worktree removal. A terminal stop failure leaves the terminal owned by the host and prevents worktree removal. New terminals for that session fail during archive. After final consent, the dialog closes and a toast shows progress. A failed archive shows its cleanup results and keeps any consented file edit for recovery.

Host shutdown stops admission, stops all PTYs and process trees, then continues host cleanup. An exited session can stay in memory for bounded replay until time or count limits remove it.

Do not persist a PTY handle, PID, route, terminal ID, live state, or transcript. Terminal persistence needs a separate decision about privacy, retention, recovery, and access.

## Keyboard, clipboard, and images

The frontend gets the platform from the host and applies terminal shortcuts. It sends normal input as ordered UTF-8 chunks within the input limit.

Image paste sends the terminal's native paste control so a compatible TUI can read the OS clipboard. Image drag and drop stages each image, asks the host for shell-safe paths, and pastes those paths into xterm. It does not send image bytes through the terminal protocol.

Drag and drop accepts at most eight images, 20 MiB each, and 40 MiB total. An interaction error does not replace the terminal screen. An xterm startup failure blocks that emulator and appears in its body.

## Rendering

Desktop terminals and startup output use the official WebGL addon through the shared xterm binding. With GPU rendering active, the binding splits binary output into 16 KiB parser writes. Only the final write receives the parsed callback, so restore barriers and output acknowledgements keep their existing order. Standard rendering keeps one write per payload because splitting its writes increases intermediate screen redraws.

`apps/electron/package.json` pins `electron` to `45.2.2`, and `.github/dependabot.yml` ignores `45.2.3`. Electron 45.2.3 rejects a canvas font string with a leading space ([electron/electron#55616](https://github.com/electron/electron/issues/55616)). The WebGL addon builds such strings, so all regular glyphs show in `10px sans-serif`. The pin also removes the upstream security backports of 45.2.3 ([electron/electron#55592](https://github.com/electron/electron/pull/55592)). The project owner accepted this risk until a fixed Electron release is available. Remove the pin when an Electron release has the fix.

A GPU initialization failure shows an actionable error and keeps output available with the standard renderer. Before the binding admits output, it releases the partial GPU context and replaces the failed emulator with one clean standard emulator. It does not retry GPU initialization. A later GPU context loss shows an error and returns the same emulator to standard rendering, preserving its output and transport. Binding disposal releases the GPU context through public DOM APIs.

### Screen-reader mode

Desktop terminals and startup output do not enable the xterm `screenReaderMode` option. In that mode, xterm keeps an accessible row tree and a live region in step with the screen. It rewrites the rows once per second during output. It measures each row. Each measurement forces a page layout. A terminal mount and each resize also realign every row. These costs delay the session page. Desktop terminals thus give up screen-reader support for speed. The mobile terminal page keeps its own `screenReaderMode` setting. Output, scrollback, input, selection, and copying keep their behavior.

## Viewport

The terminal view uses the shared xterm binding. The binding measures the visible container and calls `Terminal.resize` only when the grid changes. It rejects a collapsed container or the fit add-on's minimum 2-by-1 grid. It does not clear the renderer before each resize. Resize scheduling coalesces changes and permits at most one reflow per 100 ms during a continuous drag. Interactive input flushes the pending fit and host resize first. Theme changes update colors without a grid resize.

## Limits and security

The host applies the same terminal limits to shells and command terminals per task, per Workspace Session, and per host. Pending terminals count through admission until activation. A limit error shows the used capacity and limit and tells the user to close a terminal. A command that exceeds the limit does not run. The host also limits input bytes, grid size, replay bytes, unacknowledged output, and retained exited sessions. Each operation uses an opaque terminal ID. Workspace activity checks include live Workspace Session terminals in the matching repository.

A browser WebSocket upgrade needs the HttpOnly app session, an allowed frontend origin, and the exact protocol name. Invalid direction, frame, or protocol version fails.

Electron and web keep `node-pty` as a production dependency. Electron unpacks native files from ASAR through Electron Builder. The web package runs with Node.js 24.14 or later and installs the native dependency with the package.
