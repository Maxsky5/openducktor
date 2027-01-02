# OpenDucktor mobile

The iOS and Android app connects to one OpenDucktor server at a time. Use a desktop or browser host with Remote control enabled or a [solo headless server](../../docs/web-runner.md#run-a-solo-server). The server keeps task data. Each runner owns its agents, Git operations, files and terminals.

[ADR 0012](../../docs/adr/0012-build-the-mobile-client-as-an-expo-shell-over-frontend-core.md) records the main decisions. [The remote host protocol](../../docs/remote-host-protocol.md) defines the host side.

## Architecture

The app is an Expo SDK 58 shell over `@openducktor/frontend-core`. It reuses the frontend-core queries, session projection, history, recovery, task operations, and drafts. It adds platform adapters, local workspace selection, and a native UI.

This diagram shows the main modules and how they connect.

```mermaid
flowchart TD
  Routes["Expo Router screens"] --> Tree["Connection tree"]
  Tree --> Composition["frontend-core owners"]
  Tree --> Owner["Host session owner"]
  Owner --> Store["MMKV per saved host"]
  Owner --> Conn["ClientConnection"]
  Life["Lifecycle controller"] --> Remote["Remote host connection"]
  Conn --> Remote
  Remote --> Transport["Native transport"]
  Transport --> Http["openducktor-network module"]
  Transport --> Socket["React Native WebSocket"]
```

| Area | Path | Owns |
|---|---|---|
| Entry | `index.ts`, `src/platform/install-globals.ts` | Platform globals, themes, Expo Router entry |
| Host session | `src/host-session/` | Saved hosts, the active connection, add, switch, remove, lifecycle, connection phases, command gate, command outcomes |
| Device data | `src/device-data/` | Device records and per-host storage on MMKV |
| Platform adapters | `src/platform/` | Remote transport, attachment staging, device files, resource files |
| Composition | `src/composition/` | frontend-core providers and local workspace selection |
| Features | `src/features/` | The Sessions list, chats, tasks, workflow, the session screen, composer, the model picker, review, files, terminals, settings, diagnostics |
| Rich content | `src/rich-content/` | Markdown, code, diffs, images, isolated WebView pages |
| UI kit and theme | `src/ui/`, `src/theme/` | Components, semantic colors, the type ramp, motion tokens, light, dark, and Midnight themes |
| Native modules | `modules/` | `openducktor-network` (HTTP, WebSocket and [local previews](../../docs/browser-tabs.md#local-previews)), `openducktor-keyboard` (hardware Enter), `openducktor-scroll` (Android scroll redraw), `openducktor-border-ray` (single-view running border ray), `openducktor-local-files` (iOS file/photo picker), `openducktor-sheet-host` (iOS sheet window host) |
| Config plugins | `plugins/` | Android network security, Android release signing, Android bundle inputs, iOS release signing |

### Design system

- The app uses the desktop brand on both platforms: slate surfaces and outlined white cards in the light theme, near-black gray surfaces in the dark theme, navy surfaces in Midnight, the OpenDucktor violet for the main action, and the desktop status colors. Navigation and sheets stay native. The tabs are JavaScript tabs with the app tab bar of `src/navigation/tab-bar`.
- Text uses Space Grotesk through the `Text` variants of `src/ui/text.tsx`. IDs, paths, and code use IBM Plex Mono.
- Screens use only theme colors. `theme.desktop` holds every desktop CSS color by its camel case name, so `text-warning-muted` is `theme.desktop.warningMuted`. `theme.palette` holds the Tailwind palette, `theme.tones` the status families, and `theme.lanes` the board lane colors.
- When three or more call sites use the same color and alpha, add a color with a role name to `theme.colors` in `buildTheme` of `src/theme/tokens.ts`, such as `insetFill` for `bg-muted/30`. Otherwise, add the alpha at the call site with `withAlpha` from `src/theme/color-alpha.ts`. Do not add hex alpha digits in a template literal such as `` `${color}40` ``: a color that already has an alpha becomes a 10-digit color, and React Native drops it with only a log line. The `anti-slop/no-hex-alpha-suffix` lint rule rejects this.
- Do not hide text or an icon glyph with a color whose value is 0, such as `transparent`. On Android, React Native reads the value 0 as no color and draws the glyphs in the default color. Use a clear color that is not 0, such as `rgba(255, 255, 255, 0)`. The `anti-slop/no-transparent-text-color` lint rule rejects this.
- A `StyleSheet.create` function returns its styles object directly, and each style reads its `theme` and `rt` values itself. The Unistyles Babel plugin finds style dependencies only there, so a style that reads a local copy or a helper does not update when the theme or the font scale changes. The `unistyles/no-stylesheet-dependency-aliases` lint rule enforces this.
- Unistyles updates styles on its own only on React Native and Reanimated views. A component of another package, such as `FlashList`, gets copies of its styles, so a theme color on it keeps the old theme. Put that color on a wrapping React Native view. When the ref of the component is its native view, as for the Gesture Handler button, wrap it with `createUnistylesElement`, as `Touchable` does. The `unistyles/no-themed-colors-on-unbound-components` lint rule enforces this.
- A value outside styles, such as the color of a spinner or an SVG, comes from `useAppTheme` of `src/theme/app-theme-context.tsx`. Only `AppThemeProvider` calls `useUnistyles`, because each call adds a native listener and builds new proxies on each render. The `no-restricted-imports` lint rule rejects `useUnistyles` and `withUnistyles` in other files.
- `TranscriptList` reads the system font scale once and provides it through `NativeParagraphKeyContext` in `src/ui/use-native-paragraph-key.ts` to its transcript lists. Shared text and native Markdown read this context and key only their underlying iOS text leaves, where Unistyles binds their styles. Shared text and native Markdown outside the transcript keep an undefined context key, as do Android text leaves. Native font props, rows, list state and editable controls stay unchanged; native text selection and leaf accessibility focus can reset on that system change.
- `ComposerTextField` measures its empty placeholder in non-compact windows to set the minimum input height. Its hidden measuring iOS text uses a font-scale key to refresh that measurement after a system text-size change. The actual input, draft, selection and focus stay mounted; compact windows keep their existing height bound.
- The keyed native Markdown text functions use `"use no memo"` to read current Unistyles values when a text leaf mounts again. React Compiler can retain scalar style snapshots from an earlier theme. Shared `Text` reads its semantic tone on each render. Callers use that tone instead of a duplicate color so a cached caller style cannot override it with an earlier theme.
- A list view with many color variants, such as a badge tone or a task chip paint, takes plain styles from `themeStyleCache` of `src/theme/theme-style-cache.ts` and the theme of `useAppTheme`. A stylesheet function runs native code on each call, so a list row calls none.
- Each screen copies its desktop component. The first tab, Sessions, is the session list of the desktop sidebar.
- `scripts/desktop-theme-tokens.ts` generates `src/theme/desktop-colors.ts` from the desktop theme tokens in `packages/theme/src/tokens.css`. It reads the theme blocks with `@openducktor/theme/blocks` and resolves each color to sRGB with `@openducktor/theme/colors`. A test fails when the two differ.
- Icons use the Lucide font, as the desktop does. `src/ui/icon-names.ts` maps each app icon to a Lucide name. `src/ui/brand-icons.tsx` draws the desktop role icons and the runtime brand marks.
- `Touchable` gives each control its press feedback on the UI thread: rows highlight, cards and buttons scale, and text controls dim.
- A runner shows as its icon with a colored status dot, then its name. Only a problem adds its status word, as in "Studio Mac · Offline". `src/features/runners/runner-field.tsx` has these parts.
- An editor of a runner setting is an `EditorSheet`, as the desktop settings dialog: Cancel at the left of the footer, then the one action.
- `ActionMenu` is the one dropdown menu. Overflow controls show a plain horizontal ellipsis. A menu choice runs after the menu has closed, because iOS cannot show a dialog or a picker over an open menu. Pass `runImmediately` for a choice that opens no modal or picker, such as the Send delivery menu, so unmounting during the close fade cannot drop it.
- A control that opens a picker, a menu, or a sheet from a form or the composer calls `blurFocusedField` of `src/ui/keyboard-dismiss.ts` first. On Android, a field that keeps the focus takes it back when the new window closes, and the keyboard then opens over the screen. `SelectTrigger` does this for every form picker and menu.
- Every toast uses the parts of `src/feedback/toast-parts.tsx` and the styles of `src/feedback/toast-styles.ts`: the card, the status icon, the chevron and close controls, the reason colors, and the button row. The subtitle, the step rows, and the folded step line of startup and operation toasts use `src/features/session-startup/step-status.tsx`.
- A toast follows the desktop toast. Its first line has a plain 16-point status icon in a 20-point column, the title, and the controls. The other lines start at the title, 28 points from the card edge: the subtitle (where the work runs), the step line ("Step 3 of 5 · Copy configured files"), and then the reason of a warning or a failure. The close icon sits as far from the right card edge as the status icon from the left edge, and the step chevrons sit under it. Muted text uses the `tertiary` tone.
- Each `ToastTone` takes an icon color from the desktop semantic tokens, such as `successIcon` or `destructive`. Step icons use the same colors. A reason uses `toastStyles.errorText` or `toastStyles.warningText`, as the desktop toast text. The card takes `desktop.raised` with the desktop border. The buttons of a toast are small and share one row under the text. A filled button in a toast is flat, as the desktop toast action.
- A swipe to a side dismisses any toast, as its close button does. A swipe toward the screen edge of the toast also dismisses it: up for a message toast, down for a startup or operation toast. `src/feedback/use-swipe-to-dismiss.ts` owns the gesture. While a toast stack or the open steps of a toast scroll, a vertical drag scrolls, and only a swipe to a side dismisses. As on desktop, a running startup or operation toast hides until its work ends, and then shows the outcome. A settled start closes for good: the frontend-core stores keep `toastHidden` and `toastDismissed`.
- A toast with long content folds it: a short message cuts its text, and a startup or operation toast folds its steps. A message toast animates its card frame with `TOAST_LAYOUT` when it opens or folds. A startup or operation card animates its height in `ProgressCard`, so the stack keeps its bottom in place. The startup stack sits above the create button of the tab bar.
- Toasts show near the top of the screen, below the tallest top bar of a screen or a sheet, so they never cover Back, Close, or a header menu. On Android, a React Native `Modal` is its own window and covers the root view, so each `Modal` renders `ModalFeedbackHost` last in its gesture root. The newest open modal then shows the toasts.
- Route sheets use `SheetScreen`, because Android form sheets have no navigation bar.
- A compact sheet that fits its content turns off the native resize animation on Android. The comment of `compactSheetOptions` in `src/navigation/sheet-options.ts` gives the reason.
- A route sheet closes through its `useNavigation` object. This sends the action to the native navigator without the state queue of the global router. A guarded form calls the release function of `usePreventRemove` before it closes. Full-height Android forms open at full opacity and use a 20 ms native fade on exit. Other route sheets keep their native detents and swipe gestures.
- Give a view that has only layout styles `collapsable={false}` when a save that closes its screen changes a style that stops flattening, such as a dimmed `opacity`. Fabric flattens a view that has only layout styles. When that style comes or goes, Fabric creates or removes the view and moves its children. On Android, react-native-screens can hold the views of a closing screen before an earlier commit mounts, and a moved view then stops the app ([react-native-screens#5202](https://github.com/software-mansion/react-native-screens/issues/5202)). See the form body in `src/features/tasks/edit/task-editor-sheet.tsx`.
- Cancel on the last open step of a workflow sheet closes the route at once, as Back does. The unmount drops the step state. If Cancel closes the step state first, the sheet shows a frame without its form and closes one effect later. A start in progress closes through its model, which dismisses or keeps its startup attempt.
- A sheet that the app root opens, such as the trust prompt, sets `separateIOSWindow`. UIKit refuses a second presentation from the root while a route sheet is open, and React Native does not try again.
- `InPlaceSheet` and `ConfirmDialogHost` use `ModalWindow`. On Android, it fades on the UI thread and keeps the window and its content until the exit ends. A caller that must unmount the sheet waits for `onDismiss`. iOS keeps its native presentation. A closed model picker builds no catalog rows before its first open.
- A window lower than 500 points, such as a phone in landscape, keeps its height for content. `useCompactHeight` of `src/ui/window-metrics.tsx` reports it. In this layout:
  - The tabs move to a navigation rail on the left edge. The create button sits in the middle of the rail's right edge, and its fan opens to the right.
  - The board shows one lane, with its cards in two columns.
  - Task details show the summary in a pane beside the sections.
  - A session shows its workflow rail and todos in a right panel.
  - Form footers put their actions in one row at normal text size. Above the 1.3 text scale, actions stack in the form's scroll view so they stay readable and reachable with the keyboard.
  - A menu uses up to three columns when the scaled columns fit the window. Its content scrolls when needed.
- `useWideLayout` is true only on a window with room in both directions, such as a tablet. A phone in landscape uses the low window layouts above, not the two-pane tablet layouts.
- Every copy action uses `useClipboardCopy` of `src/platform/use-clipboard-copy.ts`. Android 13 and later shows its own preview of the copied content, so a copy there shows no success toast. A failed copy always shows its reason.
- The app draws edge to edge. A scroll view that ends at the bottom edge of a pushed screen pads its end with `useScreenEndSpace` of `src/ui/screen.tsx`, so its last rows scroll clear of the Android navigation buttons. A tab screen uses `useTabBarSpace`.
- Stack headers are opaque by default, so fixed controls and composite screens stay below them. A root screen with a collapsing large title opts into a transparent header and gives its scroll view `contentInsetAdjustmentBehavior="automatic"`. Tasks uses a stable native search button on iOS so a growing search field cannot cover fixed controls. Sessions keeps its iOS search field below the native header and above the list. The field shows its outline at touch-down and takes focus in place. Files places its iOS search field in the scrolling list header. `useHeaderSearchOptions` disables toolbar integration so the custom bottom navigation cannot cover search.
- Tasks uses its workspace picker as the native header on both platforms, with no extra page title or workspace row. Task-card actions center their wrapped rows within their minimum height.
- The first Sessions list shows in one frame, when every source that decides its rows, their order, and their group has answered: the saved sessions, the tasks and their sessions, the side chats, the snoozes, the subagents, the live status of each workspace (`liveLoadingWorkspaceIds`), and the grouping setting of the host. A failed source counts as answered. Until then, the skeleton shows, and the Needs you badge and the connection banner stay hidden, so no row comes, moves, or changes its group after the list shows. A failed connection shows the connection state instead. Later changes show as they come. The list mounts again for a new row count only until its first layout (`onFirstLayout`), so rows that arrive later do not mount it again, and the skeleton stays over it until then.
- When a session changes groups, its row moves above the other rows and headers. `SessionCell` uses the desktop times and curve from `@openducktor/theme/session-list-motion`. It moves only the content of a cell so FlashList can measure its final layout. An interrupted move or fade uses the position that the row has on the screen. The list compares only mounted cells. It skips new moves that start and end below the screen. It skips moves on the first draw, during a scroll, while another screen has focus, and when the reader requests reduced motion. The grouping switch changes at once. The list uses the grouping of the displayed rows to skip motion when the new groups arrive.
- Sessions subtracts the scroll correction from each row position before it compares layouts. Android can reduce the scroll offset when the list gets shorter, even if the first visible row stays in place or disappears. FlashList reports this change once, even with reduced motion. The list records the new positions even when only the last row changes height. On Android, `redrawOnScroll` draws the new positions and the correction in the same frame. When the list gets shorter, `SessionExits` keeps a copy of each departing row visible while FlashList measures the rows. On Android, the preview uses [RowPicture](modules/openducktor-scroll/README.md) to record the row before FlashList reuses the cell. The copy fades at its old screen position behind the moving rows. If the last session leaves, the list fades as the empty state replaces it. The copy takes no input. Session copies omit the swipe and menu controls. Copies from one layout expire together. FlashList can reuse the cell immediately. If the row returns before the fade ends, the row takes the opacity of the copy and fades back in without the delay of a new row.
- Sessions shows its scope control, the selected workspace or All workspaces, for any number of workspaces, as the desktop sidebar does. The app keeps the last choice for each saved host. A choice that the device cannot save shows an error and keeps the scope that the list has. While the workspace list loads, the skeleton holds the place of the control (`SessionScopePlaceholder`). The labels of the control stay on one line (`singleLineLabels`), and each placeholder segment takes its height from an unseen line of label text, so both have the same height at each text size. Android scales large text less than the font scale, so a height from the font scale does not match the text.
- A control that a first load shows draws in full in its first frame. `SegmentedControl` sizes and places its thumb in percent of the segment row, so it needs no measure. A part that waits for a measure shows a frame without it, and each new mount of the control shows that frame again.
- Empty and error content stays in the screen's bounded scroll view so text and actions remain reachable at large text sizes.
- Pending requests and the composer share one bounded input scroll view. The transcript keeps its own virtualized list, and the input scroll reveals focused fields within the keyboard viewport.
- `src/ui/haptics.ts` gives one haptic for each user action. A haptic never carries meaning alone.

### Models

- In **Host**, open **Models**. The screen uses `useModelsPage`, as the desktop **Settings** > **Models** page does. Each change saves immediately.
- The screen opens on **All runners**. Select a runner at the top to make an exception for that runner. The reset button removes its exceptions. **Roles** shows or hides the roles that use the default model.
- Select the star of a model to change a favorite, and the switch to turn the model on or off. Select a provider to show its models, and use its switch to turn all of them on or off. **Actions** change only the models that match the search and the filter.
- Select a default, naming or role model to change it. If you turn off a model that a default uses, the app first names that default.

### Runners

- In **Host**, open **Runners**. Select **Connect runner** and follow the [connection steps](../../docs/web-runner.md#connect-a-runner).
- Select a computer to see its repositories. Use the computer menu to rename the runner, copy its ID or revoke its access.
- Use **New workspace** for a new repository. Select **Existing folder** or **Clone**. After a clone, the app uses the Git provider of that repository. For an existing folder, it asks first. If the provider is not ready, you can continue without it or stop the setup. Use **Advanced** to change the workspace ID or target branch.
- To use the new workspace on a second computer, turn on **Link another runner after creation**.
- To use an existing workspace on another computer, select the workspace name in **Tasks**, scroll to the runners of the workspace and select **Link another runner**. Choose its Git folder or clone the configured repository over HTTPS, or over SSH if the form shows both. Select **Cancel clone** to stop a running clone. The link does not change the current runner of the workspace. You can also open **Runners**, select that computer and select **Link** next to the repository.
- To change the folders on one computer, open its repository. Select **Change** next to the repository folder or the worktree folder. A change to the repository folder clears trust.
- Review shared commands, environment variables and workflows on first open. Each folder on each computer has its own trust decision. You can continue without trust. Review changes to shared commands or environment variables before you approve them.
- To change commands or copy paths on one computer, open its repository and select **Actions and worktrees**. Select **Reset** to remove a custom value.
- In **Environment variables**, select **This runner** to change a value on that computer. Select **Workspace** to change a default for all computers. You can edit workspace defaults when the computer is offline. New terminals, repository actions and worktree removal commands use these values. Do not enter secrets.
- Choose a runner for an unassigned task or a new Workspace Session. Branches, runtime profiles, models and favorites follow the selection. A side chat stays with its parent.
- To move a task or saved chat, select **Move to another runner** in the session menu or task details. If the only destination is available, the app selects it for review. Otherwise, choose a runner from the list.
- Check the task or Workspace Session, the destination runner and the source cleanup. The runtime icon identifies the runtime for each model. Check the destination profile and change it if necessary. Open **Folder paths** to inspect or copy the full paths. If a runner is offline, reconnect it before you move the task or session. Select **Move task** or **Move session** to start. You can close the sheet while the move runs.
- An open session follows its task or saved chat to the destination runner. It keeps its native session ID and unsent draft.
- When a runner goes offline, you can still copy links and read unsent drafts for the session and its side chats. The app removes the live session controls until that runner reconnects. Changes, Files and Terminals name the offline runner and open again when it reconnects. Each of these views shows how to reconnect the runner, with the start command (`RunnerProblem`). Other runners stay available.

### No project

No project is a system workspace for sessions without a repository. [ADR 0016](../../docs/adr/0016-run-sessions-without-a-repository-in-no-project.md) gives the decisions.

- Views read `hasRepository`, `hasTaskBoard`, and `isEditableWorkspace` of `@openducktor/frontend-core/workspaces/workspace-functions`. Do not compare the workspace ID in a view, and do not read an empty `checkouts` list as No project.
- The workspace choice of a new session offers No project on each host that supports it. The workspace list shows it only after its first use, because only then the host lists it.
- While No project is the selected workspace, the Tasks tab does not show, and the create button opens a new session at once. The Tasks header holds the workspace picker, so the Sessions header shows it in this state.
- `WorkOwnerScreen` takes `needs="folder"` for Files and Terminals, and `needs="repository"` for the Git views. No project has a folder for each session and no repository.
- The demo runs No project sessions too. `src/demo/demo-no-project.ts` has its state.

### Host connections

- The app saves a host only after discovery, negotiation, and the first synchronization succeed.
- One `ClientConnection` exists for the active saved host. A host switch saves drafts, unmounts the connection tree, disposes the connection, and creates a new one.
- Draft attachments use private device files keyed by saved host, draft and file ID. Saving or changing the runner keeps the files on the device. Send and Queue stage them on the selected runner after model validation. Removing a saved host clears the files for its drafts.
- Each saved host has its own MMKV instance for drafts, the selected workspace, the scope of the Sessions list, and UI state. Credentials use Expo SecureStore. Host removal waits for both stores to be cleared and reports a failure before removing the saved entry.
- A saved host keeps the scoped `hostId` after authorization. Pairing at a known address replaces a legacy host ID while retaining its device-local ID, label, and drafts. A legacy global ID never merges hosts.
- After secure pairing at a new address, the app can move a saved host with the same scoped `hostId` to that address. It keeps its name and its MMKV instance, and the app adds no second entry.
- If drafts cannot be saved during Add Host, the same attempt keeps its approved connection while the user confirms draft loss. Consent continues the switch without another code. Cancel keeps the current host and removes the temporary candidate.
- The app reads each entry of the saved host record on its own. A damaged entry stays unchanged in the record until the user removes it. The host lists show it with its reason and a Remove action. Removing it deletes the MMKV instance of its ID. An active host ID of a damaged entry means no active host.
- Only a saved host record that is not JSON or has no host list shows the reset screen. The reset deletes the record and the MMKV instance of each host ID that the record still names.
- The lifecycle controller keeps the connection active in the foreground with a network link.
- When the app goes to the background or becomes inactive, it saves drafts at once. iOS reports only `inactive` while the app switcher shows, and a swipe there ends the app. Git refreshes and session read marks react only to the background, because iOS also reports `inactive` while Control Center or a system sheet shows.
- The app keeps a live connection for 60 seconds in the background, because Android reports the photo picker, the share sheet, and permission dialogs as background. If the connection drops, the app pauses automatic attempts until it returns to the foreground.
- A live network event replaces an older device read. Each return starts a fresh read because Android can report no link while the app is in the background.
- On return or a change of network, the app checks the open channel with a [negotiated probe](../../docs/remote-host-protocol.md#portable-client-and-recovery). Host controls wait for the reply. A healthy channel keeps its subscriptions. A new network or another pause cancels the previous check.
- With an older host, a change of link starts a new connection. After a pause of at least 5 seconds on the same link, the client waits for the next channel frame.
- A return after 60 seconds starts a new connection even if suspension stopped the close timer. A short absence keeps an attempt in progress. After 10 seconds in the background, the client replaces an unfinished attempt.
- On return, a disconnected client starts a new attempt immediately. The connection phase shows Reconnecting while the app waits for the new attempt. A permanent failure stays visible until the user corrects it.
- For 5 seconds after a return, the app shows Reconnecting between attempts while the VPN or Wi-Fi radio starts. If an attempt is in progress when that period ends, the app waits for its result. A permanent failure shows at once.
- While the app restores a session, it shows messages from the last successful history read in memory. A refresh notice appears while the app checks the history or a working session waits for replay. The session controls wait for current history.
- The task board checks the task store and Git provider when its screen has focus. A preloaded board does not delay the return to Sessions.
- The connection banner shows Reconnecting and Restoring only after 800 ms, so a quick reconnect after unlock shows nothing. A failure shows at once.
- A host read, such as the session history, waits for the reconnect and runs again. The [reconnect timeout](../../docs/remote-host-protocol.md#portable-client-and-recovery) pauses while the connection is inactive. A session history that failed while the host was away loads again when the connection returns.
- The host sends Git change lists in parts so all file names and counts can arrive. Changes reads a deferred patch when you open the file. A partial patch shows the size of the complete patch and a link to the file when it exists. For other commands the host refuses a reply over 32 MiB, and only that command fails. The connection stays connected. A host with `history.compact_pages.v1` serves bounded compact pages through `agent_runtime_load_session_history_page`. Compact pages omit file edit diffs, computer use screenshots, completed command outputs, and the system prompt until the user opens them or scrolls earlier pages into view. On an older host with `history.tool_details.v1`, the app reads full history with `toolDetails: "on_demand"`. See [reply size and compact reads](../../docs/remote-host-protocol.md#reply-size-and-compact-reads).
- One expo-network listener stays for the app process. The iOS module cannot restart its path monitor after its last listener goes.
- Every control that sends a host command reads one command gate. The gate is open only while the connection state is `connected`. Draft editing stays available.
- The app never resends a mutation, reply, message, or terminal input after an unknown outcome. It reads the current host state after the reconnect.

### Fast navigation

Follow these rules, or sheets and screens open and close late. React Native shows a navigation only after its JavaScript work ends, so each render that a navigation causes adds delay.

- Read `useIsFocused` only in a leaf component, as `PublishVisibleSession` does. Use `useFocusEffect` when the focus only starts or stops work, as `BorderRay` does. A sheet takes the focus, so a screen that reads it renders again when a sheet opens or closes.
- Gate the reads of a screen with `useScreenInView`, as the work views do. It changes only when a pushed screen covers or uncovers the screen, not when a sheet opens.
- Make a session store selector return only the values that its views show.
- Keep `experiments.reactCompiler` on in `app.config.ts`. Expo Router renders every mounted route and navigator again on each navigation. The React Compiler memoizes the elements of each component, so that render stops at the first unchanged element.
- Keep each component in a form that the React Compiler can compile. The `react/*` lint rules report each component that it skips. Fix the cause, or add a disable comment that gives the reason. Destructure a hook result that holds a ref, as `ActionMenu` does with `useAnchoredPopover`. Name a ref that a hook takes with a `Ref` suffix. Put cleanup after `try` and `catch`, or use `.finally()` on one promise, because the compiler does not compile `finally`.
- Open a session from a row of a list with `pushAncestorSingletonScreen`. It pushes in the press event, without the routing queue. It throws when no stack above has the screen. A sheet, a notification, or a link opens a session with the router, because it must also close or select other screens.
- The Tasks tab mounts after Sessions shows its list, when the app is idle (`PreloadTaskBoard`), on both platforms. A board that mounts with the first screen slows the first load: on a slow Android emulator, the first list showed about 15% later.
- Defer work that shows nothing in the first frame of the session screen. `runAfterTransition` selects the workspace of the route after the slide, because that selection renders the Sessions list again.
- `ScreenSettledProvider` tells the views of the session screen when its slide ends. Until then, the transcript renders only the rows in view and loads no earlier page, and the runtime attach does not report its result. The attach itself starts at once.
- On Android, `useSessionPreload` mounts the real session screen while the finger is down on a row, so the tap only attaches it. A scroll, a swipe, a long press, or another push removes that screen again. The router reuses a preloaded route by its name alone, so `dropSessionPreloadUnlessSameParams` keeps it only for a push with the same params. Do not add `getId` to the route.
- A preloaded session screen starts no runtime, sends no command, changes no params, and takes no focus. It can run cached host reads, such as the session todos. Gate each new side effect of the session screen with `useRoute().isPreloaded`.
- The native slide starts before the screen reads a new animation. `AppStack` therefore gives a session its `stackPresentation` and `stackAnimation` as constant native props, and the push changes only the activity state.
- Read `navigation` from a ref in a callback that the transcript rows get. A push gives a preloaded screen a new `navigation` object, and a new callback would render each row again.
- The session screen reads the task and its session groups once, in `SessionTaskProvider`. The header, the workflow rail, and the side panel read them with `useSessionTask`.
- A press on a subagent or a side chat loads its history before the tap ends (`useSubagentHistoryPreload`), so the child opens with its messages.
- Mount a closed sheet with `useOpenedOnce`, and mount the hooks of an action with its first press, as `useSessionTaskActions` does. A task action of another workspace stays disabled until the app selects that workspace.
- While a session only attaches to its runtime (`settling`), its request cards keep their open look and show no reason, although their commands wait. The attach is short on each open, so a reason line would move the transcript.
- The pending requests and queued messages that the app has show with the screen (`LayoutAnimationConfig skipEntering`). Only later ones fade in.
- Import `useFocusEffect` from `expo-router/react-navigation`. The hook of `expo-router` renders its caller a second time in each mount.
- On Android, a session row uses `feedback="none"` on purpose. A press must not flash, scale, or move the row before the slide.
- The Android slide starts one frame ahead (`SLIDE_OPEN_LEAD_MS` in `plugins/with-android-stack-fades.js`), so its first frame already moves. The `<set>` needs `shareInterpolator="false"`, or `react-native-screens` replaces the curve of the slide.
- The session route shows the real session screen in its first frame, with the rows and the header that the app has in memory. `AgentStudioWorkspaceScope` gives the screen the workspace of its route while the app still selects that workspace. Do not add a placeholder screen or wait for the end of the push.
- On Android, the session screen draws its header bar itself (`InlineStackHeader`), so the bar and the rows show in one frame. iOS uses the native bar.
- Read the navigation state in `AppStack`, not in `AppLayout`. `useNavigationState` renders its caller on each navigation.
- The Send button turns only for a send. While a session gets ready, the button stays dimmed and the send stays blocked. A suggested prompt shows from the first frame (`isSettling`), because a late one changes the height of the composer.
- Close a screen or a sheet with `closeScreen(navigation)` from `src/navigation/close-screen.ts`. `goBack`, `router.back`, the `pop` helpers, and a `dispatch` of a back action go through the routing queue of Expo Router, which adds a render and a scan of the whole tree. The `expo-router/no-queued-back` lint rule finds them.
- Give each endless CSS animation its style from `useEndlessAnimation`.
- Render a list with the `FlashList` of `src/ui/flash-list.tsx`. It renders the first screen of rows in one or two passes. The `no-restricted-imports` lint rule blocks the `FlashList` of `@shopify/flash-list`.
- To know that a FlashList drew its first rows, use `onFirstLayout` of the app `FlashList`. FlashList keeps its rows invisible until its first layout commits, and it calls `onLoad` only at a later render of the list, which an idle list does not make.
- Do not read a shared value with `get()` on the JavaScript thread on a tap path.
- Measure a speed change on a release build with `atrace`, from the finger release to the first frame that shows the result.

### Transcript list

- The `latest` transcript list is an inverted FlashList. Rows that mount while the reader scrolls toward earlier messages go to the far end of the list, so they move no row in view.
- On hosts with `history.compact_pages.v1`, the app loads mobile transcripts in bounded compact pages of up to 250 messages or 768 KiB without the system prompt. The host snaps page starts to turn boundaries when possible. The `latest` list loads the next earlier page when the top is less than two screens or 1200 points away. It checks this on each scroll and after each page, because a page can leave the height of the list unchanged. Prepended pages keep bottom streaming frozen, keep the viewport anchored, and avoid a false New activity pill. `TranscriptTopEdge` shows a loading indicator, a retry banner on error, or a Load earlier messages button.
- Do not replace it with the non-inverted FlashList chat setup (`maintainVisibleContentPosition` with `startRenderingFromBottom`). In that setup, each row that mounts above the screen moves all rows and the scroll. On Android, flings then drop frames and the transcript jumps.
- A row that changes size, such as a part that opens or loads its full text, keeps its top in place, and the rows under it move. While the first item of an inverted list is out of view, the FlashList patch anchors the topmost item in view, instead of the first visible item. When the topmost item itself opens or folds, `resizeItem` uses the item above it as the anchor. The list picks that item again on each scroll. It never picks the top edge row, which has no place of its own: an earlier page would then pull the reader up into its messages. While the first item is in view, the list keeps it in place, so the transcript keeps its bottom in view, as the pinned desktop transcript does.
- A long jump to an end shows a second list that waits, hidden, at that end. The transcript mounts that list after the scroll rests for 200 ms, and each scroll event starts that wait again, so its mount never drops a frame of a fling. A jump that comes sooner scrolls the list on screen.
- A paragraph with inline code draws the code boxes from its native text layout. `markdown-inline.tsx` keeps the last measurements in one cache, by content, typography, font scale, and pane width (`usePaneWidth`). It keeps a measurement only after the native layout reports the lines of that text. A row that mounts again then draws its boxes in its first frame. On Android, letter spacing goes to both sides of a glyph. Punctuation next to a code box takes two insets, and the space on its other side gives one back (`edgeSpacing`).
- When a row gets shorter while the reader is at the far end of the list, Android first clamps the scroll offset to the new end. The FlashList patch then moves the list only by the rest of the correction. iOS keeps the offset, so the patch moves it by the whole correction there.
- A tool run opens and folds with a FLIP motion (`FoldReveal` and `transcript-fold-motion.ts`). The list takes its new layout in one commit: the new height of the row, the new places of the other rows, and the scroll correction of the anchor row. In that commit, each moved cell keeps its old place with an offset on its content, and then glides to its new place with `useGlideStyle`. Motions that overlap add up, so a row that comes during a fold does not wait.
- Do not animate the size or the place of a cell itself: the list measures its cells, and the native `maintainVisibleContentPosition` correction reads the moving frames.
- The one commit needs the new height before the row renders it. Content that opens measures itself first, out of the layout. The FlashList patch adds `resizeItem(index, delta)`, which gives the layout manager the new height of the item and of every rendered item, and corrects the scroll in the same render. The motion is React state of the list, so it renders in the same batch as the new layout. A fold starts after the commit of the press, because the list measures its rows at the end of that commit, and that measure would replace the new height.
- While a motion runs, the cell of the run lies under the other cells, and the cells under it on the screen have the opaque screen background. So they cover the calls that open or fold while they move. The motion finds its row by key (`followPivot`), because a row that comes during the motion changes the index. At rest, a cell has no layer and no background: a layer moves a recycled cell among the native views, and a background draws each pixel of the list once more.
- A part that the reader opens or closes changes the size of its row. It does not add or remove list items. A tool run, as on desktop, is one item for this reason. `transcriptListItems` takes the runs from `groupToolRuns` of the frontend core. Its fold uses `useDisclosure` like the other parts, and its bar of earlier calls uses `useKeptHiddenCalls` from the same store.
- Tool runs and tool calls that read or return raster images render a horizontal `ToolImageStrip` inside `ToolRunListRow` (outside `FoldReveal` so the run stays one list item and thumbnails stay visible when folded), inside `ToolCallRow`, inside `ComputerUseRow`, and in `ToolCallDetails`. Local host images load only while the row is near the viewport and write directly to device cache files through `localImageResourceQueryOptions`. Tapping any tool, generated, or Markdown image opens the single connection-level `ImageGalleryModal` hosted by `ImageGalleryProvider` inside `ConnectionTree`, with swipe paging, Reanimated pinch-to-zoom, double-tap zoom, swipe-down dismiss, bottom filmstrip, and Copy and Share actions.
- A send to another agent and the wait that directly follows it for the same message are one item, as the desktop `joinAgentExchanges` makes them. `transcriptListItems` pairs them with `readSessionSendId` of the frontend core, and the item shows them as one exchange: a header with the other agent, a line for the sent message, and a line for the reply. A send or a wait without its pair shows as an exchange of its own. A press on the exchange opens both lines to their full text and shows the actions that open the session and the call details. A message that another agent sent to this session shows as a user bubble, with its sender on a line above it.
- A press on a call opens the tool call screen, a pushed screen, so a swipe or Back returns to the transcript. The session screen stays under it and keeps its transcript live. `tool-call-sources.ts` gives the screen the live call and the session facts of that transcript, so the screen does not load the session again. The route names the session by its identity, because a route param comes back decoded and the session key encodes its parts.
- With the `collapseFinishedToolCalls` device preference, a run whose calls all ended and that another row follows folds, as on desktop. `transcriptListItems` marks such a run as `settled`. The fold is the default of its disclosure, so a run that the reader opened or folded keeps that choice. It folds with the same motion as a press.
- A call shows the icons of the desktop: a spinner while the agent prepares it, moving bars while it runs, and the icon of its tool after it ends. The icon sits on the middle of the first text line of the call, and its error opens under it.
- A transcript that waits for its rows shows its skeleton late (`DELAYED_FADE_IN`), so a fast load shows none. Its delay differs from the desktop `fade-in-late` delay. `useTranscriptLoadPhase` gives the wait, with the same rule as desktop. Each step of the session screen, such as its workspace, its owner, and its transcript, shows the same skeleton. Its turns sit above the composer and fade toward the top, and it shows no text; assistive technology reads its label. A skeleton that showed in full fades out behind the rows that replace it (`useTranscriptSkeletonExit` in the frontend core), so the swap shows no empty frame.
- New content at the latest message glides the transcript up in 200 ms, as on desktop. `transcript-growth.ts` reads the two latest rows in the layout commit of the list and gives the distance. `GlideView` then moves the list as one view, so a glide renders no row. The frame around the list clips it. The list itself does not clip, so the rows that leave at the top stay in view during the glide. Streamed text uses the same glide for each new line.
- `useGlideStyle` in `glide-view.tsx` is the one way to glide transcript content. Read its comment before you change it: it gives the rules that keep each glide in the frame of its commit.
- A row that comes over the latest message, such as "Worked for", moves only the rows over it, with the fold motion.
- A suggested prompt changes the height of the message field smoothly, and the transcript follows. `useMinHeightMotion` animates only the minimum height of the field. Do not give a suggested prompt to the native input as its placeholder: the input would take the full height at once.
- A long tool run that shows its latest calls moves them up by one line in a clip when a new call comes, as on desktop.
- A row that comes while the agent works fades and rises in once (`transcript-arrivals.ts`, `RISE_IN`). The "Worked for" row of the turn that ends does the same. The rows that a session opens with, earlier pages, and rows that show later than 300 ms after they came show at once. A later call of an open tool run moves in by itself in the run.
- A tool row keeps its views when its call ends. Do not key them by the phase of the call, and do not change their wrapper when the details of the call come. Both mount the row again, which looks like a flash. Only the icon changes with the phase.
- Give each CSS animation that starts hidden the `backwards` fill. Without it, Reanimated can show the content in full for one frame before the animation starts.
- The transcript renders streamed changes with `useDeferredValue`, so a burst renders once. Do not give it an initial value: the first frame of the session must have its rows.
- The rows that come after a load of the session show together, in one frame and without motion. Desktop reveals them row by row, but on a phone that motion looks like a slow load during the slide.
- The FlashList patch lets a row that fills the list take its width from the list (`fillsWidth`). A rotation then resizes the rows in the native layout, before the list measures them again.
- The button to the first message shows from the first scroll. A new list measures its content during the slide, and that measure does not show the button.
- [`modules/openducktor-scroll`](modules/openducktor-scroll/README.md) makes each Android transcript scroll view draw a scroll in the frame of the layout change that caused it.

### Cited passages

- The phone shows the cited passages of sent and queued messages as read-only chips. It cannot create citations. See [Chat citations](../../docs/chat-citations.md).
- The transcript list reuses its rows, so the rows hold no sheets. `SentFeedbackScope` in `src/features/feedback/sent-feedback.tsx` shows the one sheet of the sent chips of the list.

### Transport rules

`src/platform/native-remote-transport.ts` connects the [network module](modules/openducktor-network/README.md) to `RemoteTransport`. The module README lists the native rules. The adapter adds two rules:

- A 3xx response is an invalid endpoint.
- A certificate failure is permanent. The app never downgrades HTTPS to HTTP.

### Session startup

- Task and workspace startup use the connection's in-memory attempt owner. New workspace sessions open as a pushed draft screen immediately and defer host creation until the first valid message send.
- Every session start reports structured steps inline at the top of the transcript for both worktree and non-worktree starts. Inline steps start closed while a start runs, and the card names the active step. They open by themselves only for a warning or a failure. The app saves no completed startup history across reloads.
- The New Session screen stays while its session starts. It shows the first message at the place that the message has in the session, and its composer stays open. The session then takes the place of the screen without a slide (`replacesDraft`), with the text, the model choice, and the focus of the composer. A start that stops before its session can open shows the recovery view.
- The session opens after a pause of 500 ms in typing (`typing-pause.ts`), because a change of the text field during a fast input can lose letters. On Android the new field takes the focus and the open keyboard from the old field in one frame ([focus handover](modules/openducktor-keyboard/README.md)). The first message stays under the transcript list until the rows of the list draw.
- Leaving a pending start moves the same trace to the startup overlay with Continue in background. Reopening the session or draft returns the trace inline. Background task submission closes its sheet at once and never changes the current screen on completion.
- The startup overlay sits above the bottom tab bar and keeps every active start available. Step lists start collapsed in the overlay and keep the user's expansion choice through updates. Open and recovery actions stay outside the scrolling details. On a short screen, the stack scrolls to keep every card and action reachable. Success expires after 10 elapsed seconds, including hidden time. Failed and canceled starts stay until dismissal or explicit recovery.
- Hiding the app keeps the existing connection lifecycle and the user's startup choice. Foreground handoff waits until the app is visible. A lost result stays unconfirmed and never sends a replacement launch.
- Action details show a separate read-only terminal page. It sends no input or resize. Read output as text takes a static accessible snapshot without announcing each output chunk.

### Side chats and subagents

- On a host that supports side chats, send `/side <question>` or select Side chats in the session menu. New side chat opens an empty composer. The sheet lists used chats and first messages that still need delivery.
- A tablet shows one child pane beside the parent. A phone shows the child full screen. Close or Back returns to the parent. The parent keeps its draft. Closing an unused side chat discards it unless delivery is still pending.
- A side chat has its own requests, composer, queue and model controls. Use **Mention in parent** to insert a reference to the side chat in the parent draft. Copy session link copies its address.
- After you send a message, open the side chat menu and select Rename to set a name or Regenerate name to ask the naming model for a new one. These actions need a writable side chat and a host that supports title changes.
- Tap an archived session title to read it and open its side chats. Restore remains a separate action.
- Select a subagent in the Subagents sheet or from its transcript card. Press and hold the card for Subagent details. Native subagents open a read-only transcript. Answer native requests in the parent.
- An OpenDucktor subagent opens an interactive session. Send follow-ups and answer requests there. Back returns to the previous session. Stop applies to the selected session and its delegated work.
- Use `@` to select an enabled model for a prompt. The text keeps the exact harness, profile, provider, and model across drafts, queue edits, and history. See [Delegate work to a subagent](../docs-website/content/coding-sessions/index.mdx#delegate).

### Runtime globals

`src/platform/install-globals.ts` runs before all other app code. It supplies a streaming UTF-8 `TextDecoder`, a grapheme `Intl.Segmenter`, `Array.prototype.toSorted`, and `crypto` when Hermes or React Native does not have them. Then it checks every global and built-in that shared code needs, and startup stops with the name of each missing one.

Hermes has no `Intl.ListFormat`, `Intl.PluralRules`, `Intl.RelativeTimeFormat`, `Intl.DisplayNames`, or `Intl.Locale`. With inline requires, a module that calls one stops the app when a screen first uses the module. The `no-restricted-properties` lint rule rejects them in the app and in the shared packages that it bundles.

### Task artifacts

- The Artifacts work view follows [task artifacts](../../docs/task-artifacts.md#mobile-app).
- A free artifact goes chunk by chunk into a device file, so its bytes never enter JavaScript memory. Only a text format reads the bytes back to show the text.
- The device file goes away when its last view closes, or when a new read of a changed artifact replaces it.

### File menu

- The file screen and the file pane of the wide Files layout have a More control. It opens the file menu: Share file, Copy file name, Copy relative path, and Copy full path. The files are on the host, so the menu has no open, reveal, or default app actions.
- Share file asks the host for a download link, writes the file into a device cache file with the same name, and opens the share sheet. A notice shows until the download ends. A failure shows its reason.
- Share file reads the stream through the HTTP transport of the app (`OpenDucktorNetwork`), which never follows a redirect and sends no `Origin` header or credentials, so the host accepts it as a native client. It appends each chunk to a part file of the resource cache.
- Share file is off, with its reason, on a host without `filesystem.file_download.v1`.
- A transcript link can open a file outside the working directory. The preview and Share file use the file's directory and the `local` scope. The menu omits Copy relative path for this file.
- The demo shows a notice for Share file, because its files are sample data.

### Demo mode

Host selection offers Try demo, and so does the Host tab of a connected host. The demo opens the real screens on the fictional Fieldnotes sample data, with no host, account, or network. From a connected host, the owner closes the host as a host switch does: it saves the drafts first and keeps the saved active host, so Exit demo leads to host selection and the next launch opens that host. [The store review guide](../../docs/mobile-store-review.md) lists what the demo simulates and what needs a real host.

This diagram shows how the demo replaces the remote host under the same client contracts.

```mermaid
flowchart TD
  Owner["Host session owner"] --> Remote["Remote host connection"]
  Owner --> Demo["Demo session adapter"]
  Remote --> Conn["ClientConnection"]
  Demo --> Conn
  Conn --> Views["Existing screens"]
  Demo --> State["Memory state and scripts"]
```

- `src/demo/` owns the demo backend. `createDemoSessionAdapter` supplies a `HostConnection`, a terminal bridge, and a resource reader for one demo session.
- The demo host client runs each call through the production `createHostClient`, so the contract schemas check every demo input and result.
- The demo state holds the workspaces, tasks, sessions, a virtual Git repository for each workspace, terminals, and staged files. Every change goes out on the same task and live session streams as a host change, so all screens show one state.
- The virtual Git repository keeps the commits of each branch. Changes compares a branch with its merge base on the selected target branch, as `git diff target...HEAD` does.
- Prompts and workflow role runs follow short scripts. A prompt that asks for a change in a worktree asks for one permission first. A role run applies its workflow outcome only when it ends normally.
- Demo terminals print scripted output for a fixed set of commands. No command starts a shell.
- The owner keeps the demo state in memory only. Reset demo and Exit demo abort the demo lifetime, so no scripted event shows after them. The owner disposes the demo connection only after the connection tree has unmounted and released its preview files.
- The demo reads and writes no saved host, credential, or host store. Device preferences, such as the theme, stay device settings.
- In the demo, web links, terminal links, and web images show a notice instead of a network request.

## Setup

1. Install the repository dependencies from the repository root: `bun install`.
2. For iOS, install Xcode 26 and CocoaPods.
3. For Android, follow [Android setup](#android-setup).

The `ios` and `android` commands build the isolated pages first, so a new clone needs no other step.

The app needs a host on the [same protocol version](../../docs/remote-host-protocol.md#compatibility) with Remote control turned on. Scan its pairing QR code to connect directly, or enter its address and six-digit code. Typing the sixth digit connects. Tap a digit to replace it; a corrected full code waits for Connect. A failure shows its reason and next action in a callout below the code. Saved access needs no new code after restart or suspension. Wrong, expired, used, or revoked access keeps the address and asks for a current code. Codes and credentials do not encrypt HTTP traffic. Use HTTPS or a protected network. On the host, open Host connection or Settings, Remote control, turn it on, and select Add device. Then copy the address or open the QR code tab.

### Android setup

Do these steps once on each development machine.

1. Install Android Studio, for example with `brew install --cask android-studio`. Open it once. Its setup wizard installs the Android SDK, the emulator, and the platform tools in `~/Library/Android/sdk`.
2. Add these lines to your shell profile, such as `~/.zshrc`, and open a new terminal. Gradle needs JDK 21 or later and `ANDROID_HOME`. The first line uses the JDK that Android Studio includes.

   ```sh
   export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
   export ANDROID_HOME="$HOME/Library/Android/sdk"
   export PATH="$JAVA_HOME/bin:$PATH:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools"
   ```

3. In a new terminal, make sure that `java -version` shows version 21 or later.

4. In Android Studio, open Device Manager and create a virtual device with a recent Pixel profile and an API 36 system image. Use an ARM64 image on Apple silicon.

### Run on Android

Run these commands from the repository root. They also work in `apps/mobile`.

| Goal | Command |
|---|---|
| Develop with hot reload | `bun run android`. Expo uses the first running device or virtual device, and starts a virtual device when none runs. It builds the debug app, installs it, and starts Metro. A saved TypeScript change shows at once. Add `--device` to choose the device from a list. |
| Use a physical phone | Turn on Developer options and USB debugging on the phone, connect it by USB, then run `bun run android --device` and select it. |
| Install the app on a phone | Connect the phone by USB, then run `bun run android:release`. It builds the release app, installs it, and opens it. It starts no Metro, so the app runs without this computer. Add `--device` to choose from more than one device. |
| Check speed and memory | `bun run android:release`. A debug build is much slower than a release build. |

A change in `modules/`, `plugins/`, or `app.config.ts` needs a new `bun run android`, because it changes native code. Press `Cmd+M` in the emulator, or shake a phone, to open the developer menu.

To connect, enter the address that Remote control shows on the host. The emulator uses the network of its computer, so a Wi-Fi or Tailscale address of the host works. Do not use `localhost`, which names the emulator itself.

### Run on iOS

Run these commands from the repository root. They also work in `apps/mobile`.

| Goal | Command |
|---|---|
| Develop with hot reload | `bun run ios`. Expo builds the debug app for a simulator and starts Metro. |
| Install the app on an iPhone | Turn on Developer Mode on the iPhone, connect it by USB, and add your Apple account in Xcode. Then run `bun run ios --device --configuration Release`, and select the phone and your development team. It starts no Metro, so the app runs without this computer. |

Apple registers a bundle ID to one team. Outside the OpenDucktor team, use an ID of your own. In `apps/mobile`, run `export OPENDUCKTOR_IOS_BUNDLE_ID=com.example.openducktor`, then `bun run native` to regenerate `ios/`, then `bun run ios --device --configuration Release`.

## Commands

Run these commands in `apps/mobile`. `bun run ios`, `bun run android`, and `bun run android:release` also work from the repository root.

| Command | Purpose |
|---|---|
| `bun run start` | Starts Metro for a development build |
| `bun run ios` | Generates the iOS project and runs the app on a simulator or device |
| `bun run android` | Generates the Android project and runs the app on an emulator or device |
| `bun run android:release` | Builds the release app and installs it on an emulator or device, without Metro |
| `bun run native` | Generates `ios/` and `android/` from the app config. The name is not `prebuild`, because `bun run build` would run a `prebuild` script first. |
| `bun run build` | Builds the isolated pages and exports the iOS and Android JavaScript bundles |
| `bun run typecheck` | Checks the app and test TypeScript projects |
| `bun run test` | Runs the unit and integration tests |
| `bun run scripts/desktop-theme-tokens.ts` | Regenerates `src/theme/desktop-colors.ts` after a desktop theme change |
| `bun run scripts/lucide-glyphs.ts` | Regenerates `src/ui/lucide-glyphs.ts` after a change to `src/ui/icon-names.ts` |
| `./scripts/generate-app-icons.sh` | Regenerates the app icons from `assets/source` |

`ios/` and `android/` are generated and ignored by Git. Change native settings only in `app.config.ts` and `plugins/`.

## Native dependencies

| Area | Library |
|---|---|
| Navigation | `expo-router` (native stack, JavaScript tabs with the app tab bar in `src/navigation/tab-bar`), `react-native-screens`. The swipe back of `src/navigation/swipe-back-detector.tsx` reads a source module and the Fabric fields of `react-native-screens`, so `package.json` pins its exact version. Test the swipe back before you change it. |
| Styles | `react-native-unistyles` v3 with `react-native-nitro-modules`. On iOS, `src/navigation/stack-theme.ts` sets the status bar icons from the app theme. The live camera keeps light icons. On Android, `AppSystemBars` sets the activity status bar and navigation buttons. `AndroidModalWindow` applies icon styles to each Android modal window. |
| Lists | `@shopify/flash-list` v2, with `patches/@shopify%2Fflash-list@2.3.3.patch`. The patch applies the guard of the open upstream pull request [Shopify/flash-list#2293](https://github.com/Shopify/flash-list/pull/2293): a cell layout event that arrives after the list data shrank no longer stops the app. It also skips a render stack entry past the end of the data in the render after the data shrank, so the list does not read an item that is gone. It also changes the anchor of an inverted list, and adds `resizeItem`. See [Transcript list](#transcript-list). Sessions uses `resolveAnchorCorrection` to give FlashList and the row animations the same scroll target. On Android, the scroll range includes the list header, rows, footer, and tab bar padding. Remove each part when a release has it. |
| Motion and gestures | `react-native-reanimated` 4, `react-native-worklets`, `react-native-gesture-handler` |
| Keyboard | `react-native-keyboard-controller`, `modules/openducktor-keyboard` |
| Storage | `react-native-mmkv` v4 for device data and `expo-secure-store` for host credentials. No biometric prompt or plaintext credential fallback. |
| Network | `modules/openducktor-network`, `expo-network` for link state |
| Files and images | `expo-file-system`, `expo-document-picker`, `expo-image-picker`, `expo-image-manipulator`, `expo-image` |
| Camera | `expo-camera` for the host QR code only |
| Menus | `ActionMenu` in `src/ui/action-menu.tsx`. An item with a submenu, such as Snooze session, shows the submenu choices in the same card. The submenu title goes back to the items. |
| Date and time | `@react-native-community/datetimepicker`, the date and time picker of the Expo SDK, for the custom snooze time. iOS shows the compact system pickers in the form. Android opens the system date and time dialogs, which use the accent color of `plugins/with-android-theme-colors.js`, so the app does not use the config plugin of the package. |
| Isolated pages | `react-native-webview` v14. HTML previews authenticate wrapper messages with a per-mount random token instead of a native patch. See [HTML previews](../docs/html-previews.md). |
| Icons | The Lucide font from `lucide-static`, `react-native-svg` for role icons and runtime marks |
| Fonts | `@expo-google-fonts/space-grotesk`, `@expo-google-fonts/ibm-plex-mono` |
| Haptics | `expo-haptics` |
| Other | `expo-clipboard`, `expo-sharing`, `expo-crypto`, `expo-splash-screen`, `expo-font` |

### Build settings

- `metro.config.js` turns on `inlineRequires`, so a module runs when the app first uses one of its imports. The first frame then runs only the modules that it needs. Imports only for their effects keep their place and order.
- `metro.config.js` resolves three imports to empty modules, because the app never runs them on the device: `katex` from `micromark-extension-math`, `expo-symbols` from Expo Router, and the locale index of Zod. The isolated pages, which render math, build with Bun.
- `package.json` sets the Reanimated static flags `ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS` and `IOS_SYNCHRONOUSLY_UPDATE_UI_PROPS`. An animation of a transform, an opacity, or a color then updates the native view directly, without a React Native commit on each frame. A change of these flags needs a native build.
- The React Native Gradle task that makes the Android release bundle tracks only the sources of `apps/mobile`. `plugins/with-android-workspace-bundle-inputs.js` adds the `packages/*` sources as inputs, so a change in a shared package makes a new bundle. An `android/` folder from before this plugin needs `bun run native`, or the release build can ship an old bundle.

## Testing

Read [Mobile tests](../../docs/testing.md#mobile-tests) for the test rules and the CI builds. The app also has these checks:

- `src/theme/desktop-colors.test.ts` fails when a desktop theme color changes without a mobile token update.
- `src/rich-content/isolated-page/build-isolated-page.test.ts` fails when a page calls a built-in that came after Safari 16.4 and that `page-src/shared/page-globals.ts` does not supply. Pages run in the system WebView, and iOS 16.4 is the oldest supported version.
- Fix each React Doctor finding. When a rule does not apply to a line, put a `react-doctor-disable-next-line` comment with a reason above that line.
- `doctor.config.jsonc` holds the React Doctor settings of the app, with a reason for each rule change. A scan of `apps/mobile` reads it instead of the root `doctor.config.json`.

## Device validation

Automated tests cannot measure frame timing, input latency, memory, or accessibility on a device. Before a release, run these checks on a release build on one mid-range Android phone and one iPhone on the oldest supported iOS version, against a real host on a protected network.

| Workload | Check |
|---|---|
| 10 workspaces, 25 concurrent sessions, 30 minutes of agent activity | Sessions, Tasks, and an open session stay responsive. Memory does not grow without end. |
| On a second device, close a task or archive a chat. Repeat with the list scrolled and with only one session left. | The row fades in place without a blank frame. The rows below it move together. With reduced motion, the change is immediate. |
| Collapse Needs you. Stop at the bottom with two Running rows above Recent. Have the second row request permission. Repeat with the first row. | The departing row fades at its old position. The Recent rows stay in place. |
| Collapse a group and open it again within 140 ms. | The rows fade back in without a flash. Rows below the group reverse direction without a jump. |
| Scroll up and down through 60 sessions while several sessions move between groups. | The list stays responsive. Each session appears once in its final group. Android logs show no Fabric mount errors. |
| Let a Running session request permission while several rows are above it. | The row moves over the other rows and headers. On Android, the frame trace shows no batch of sibling removals and insertions for the change in drawing order. |
| A session with 10,000 transcript entries | Scrolling, Jump to latest, and message navigation stay smooth. |
| An answer of 200,000 characters | The session opens without a pause, and the answer scrolls smoothly. |
| A board with 2,000 tasks | Column paging and scrolling stay smooth. |
| A 5,000-line diff in Changes and in a Tool Call | Changes scrolls smoothly. In the transcript, Show all opens the full diff in its own list. |
| Background for 5 seconds, then for 2 minutes; network off and on; host restart; host switch | The app reconnects, restores work, and repeats no command. |
| VoiceOver and TalkBack, large text, rotation, light, dark, and Midnight themes | Every control has a label and a usable size. |
| Midnight on light iOS and Light on dark iOS | The clock and battery stay readable in setup, tabs, sessions and sheets. The live camera keeps light icons. |

Measure frames with the Android GPU rendering profile (`adb shell dumpsys gfxinfo com.openducktor.mobile`) and the Xcode Instruments Animation Hitches template. Measure memory with Android Studio Memory Profiler and the Instruments Allocations template. Record the device, OS version, build number, and the results in the release pull request.

### Native layout smoke check

Use `test:native-layout` for task headers, task actions, search, filters, details, rotation, workspace changes, foreground return, and composer keyboard layout.
The check runs on an installed Release build against a development host, in both themes, both orientations, and normal and accessibility-large text.
It checks native control geometry and interactions, and saves local PNGs for visual review.
It does not approve visual QA or measure performance.

1. Install `agent-device` 0.21.36 and the platform tools, and boot an isolated iOS simulator or Android emulator.
2. Install a Release build, pair it with the development host, and create two QA workspaces through the host UI.
3. In the first workspace, create a Backlog Bug with a short title, a Feature with a long title, and an idle workspace session with an empty message draft; keep the second workspace empty.
4. Close any earlier automation session to restore its real keyboard, then run the command below from `apps/mobile` with a fresh session name and output directory.
5. Read every PNG for clipped text, button alignment, contrast, safe areas, and keyboard overlap before accepting the result; keep captures local and put only a concise result in the task.

```sh
bun run test:native-layout \
  --platform android --device emulator-5554 --session mobile-layout-android \
  --workspace mobile-layout-qa --empty-workspace mobile-layout-empty \
  --task-title 'Mobile QA short bug' --chat-title 'Mobile layout keyboard QA' \
  --output /tmp/mobile-layout-android
```

For iOS, set `--platform ios` and use the simulator UDID for `--device`.
To repeat one profile, add `--profile light-large-portrait` or another combination of `light|dark`, `large|accessibility-large`, and `portrait|landscape-left`.
Here, `large` is the normal iOS text category; Android uses the corresponding scale.
The check selects Bug in the filter, opens details, types and clears an unsent draft, and switches only between the supplied QA workspaces.
It requires a real visible keyboard and checks Android action-text centering from native child bounds.
On iOS, enable the predictive keyboard.
The check bounds the settled message field below the header, checks the space above the keyboard, and taps an on-screen key to confirm that resizing keeps the selection.
Android text entry uses ADB because `agent-device` 0.21.36 `fill` re-enables auto-rotation; each captured PNG must match the requested orientation.
An Android keyboard can use its native full-screen editor in landscape; the check verifies text entry there, dismisses it, and then checks the app content and cleared draft.
It leaves the automation session open for inspection and restores light appearance, normal text, and portrait orientation on exit.
After review, run `agent-device close --session <name>`.
The ordinary Bun suites exclude `native-tests`, since they do not load React Native components.

### Session swipe actions

On a phone in portrait, swipe a session to the right for **Snooze** or a workspace session to the left for **Archive**. From `apps/mobile`, run the command for the visible action.

```sh
bun run native-tests/swipe-actions.test.ts <agent-device-session> Snooze
bun run native-tests/swipe-actions.test.ts <agent-device-session> Archive
```

The test checks that the button fills the height of the session. For **Snooze**, it also taps the button and checks that the menu stays aligned with it. Repeat with a row near the top and a row near the bottom of the screen. Check a two-line title with large text.

On a session with both actions, reveal **Snooze**. Swipe left quickly past the closed position. The row must stop at its original position without showing **Archive**. Repeat in the other direction with **Archive** open.

Start with the row closed. Drag it slowly in both directions without lifting your finger. Only the exposed side must show a color. Release near the center and check that no color shows around the closed row.

### Snooze during a live list update

The Sessions list passes `entry.key` to `ActionMenu` as `ownerKey`. When FlashList reuses a row, `usePopoverState` discards the old menu and cancels pending measurements. The row keeps its native views.

On the same row, `useActionSubmenu` keeps the wake times that the menu showed when it opened. If the session needs input, another client snoozes it, or the connection closes, the app discards the snooze choices. This also cancels a selection that waits for iOS to dismiss the menu.

`src/ui/use-popover-state.test.ts` checks the menu state for both platforms. Use the following steps to check the native gesture and the live update together.

Use a test host with snooze support and at least 40 sessions so FlashList can reuse a row.

1. In **Sessions**, fold **Needs you** and leave **Recent** open.
2. Swipe a running session to the right and tap **Snooze**.
3. Keep the choices open until the agent asks a question or requests permission.
4. Check that the session moves into **Needs you** and the menu closes. Check that no other session moves to **Snoozed** and no custom time form opens.
5. Expand **Needs you** and repeat steps 2 to 4 with another running session. Check that the choices close even when the session stays visible.
6. Swipe a session in **Recent** to the right. Tap **Snooze**, then **Custom…**. Check that the form shows the title of that session.

### Child session navigation on Android and iOS

Open a QA session in portrait on a phone with `agent-device`.
Start with a completed child card in view and the keyboard closed.
Use short text replies so the middle of each child screen has no horizontal scroll area.
From `apps/mobile`, pass the automation session and the visible card titles in order from parent to child.
This example uses the session `child-review` and two levels of delegation.

```sh
bun run native-tests/child-swipe-back.test.ts child-review "Oak branch" "Birch leaf"
```

The test opens each child, cancels and completes a swipe at each level, and checks the original card position.

On iOS, put `--ios` after the session name.
The test starts each swipe at the left edge and repeats the return with the Back button.
It also checks that the title leaves space for Run details.
Repeat the check with large accessibility text and a long child name.

```sh
bun run native-tests/child-swipe-back.test.ts child-review --ios "Oak branch" "Birch leaf"
```

To test horizontal scrolling, start in an open child with a wide Markdown table and code block in view.
Scroll both blocks to their left edges.
Pass `--scroll`, the child title and the start of one unique text label per block.
Use labels that stay at least partly visible when you scroll to the right edge.
The test checks that each block moves and returns to its first position without closing the child.

```sh
bun run native-tests/child-swipe-back.test.ts child-review --scroll Haiku "Row index 064" "function sum("
```

### Files search focus on iOS

Open a loaded folder in Files with an empty search. Run `bash native-tests/files-search-focus.sh <agent-device-session>` from `apps/mobile`. The test clears the search and types again without tapping the field.

### Trust prompt above a sheet on iOS

The test needs a workspace with two runners and an untrusted checkout with shared files on the second runner. Open **Workspaces** for that workspace and scroll to its runners. From `apps/mobile`, pass the `agent-device` session and the name of the second runner. The test selects that runner and checks that the trust prompt opens above the sheet. It does not change the trust.

```sh
bash native-tests/trust-prompt-over-sheet.sh trust-review "Laptop B"
```

## Release

[The release process](../../docs/release-process.md#build-the-mobile-app) builds the store binaries and lists the secrets. [The store review guide](../../docs/mobile-store-review.md) gives the reviewer steps of the demo, its feature coverage, and the store metadata updates.

- Before the first release, the project owner creates the App Store Connect and Google Play app records for `com.openducktor.mobile`. Google Play requires a first Android build that the owner uploads by hand.
- `plugins/with-ios-release-signing.js` sets manual signing on the app target only. Signing settings on the `xcodebuild` command line also reach the Pods targets.
- A local Android release build without `OPENDUCKTOR_ANDROID_UPLOAD_KEYSTORE_PATH` signs with the debug key. Use it only for profiling.

## Permissions

| Platform | Permission | Reason |
|---|---|---|
| iOS | Camera | Scan the host QR code |
| iOS | Local Network | Connect to hosts on the local network |
| iOS | App Transport Security exception | Plain HTTP to hosts on a protected network |
| iOS | Photo library add | Save Image in the share sheet |
| Android | `INTERNET`, `CAMERA` | Host connections and the QR scan |
| Android | Cleartext traffic, system trust anchors only | Plain HTTP to hosts on a protected network |

The app asks for camera access only when the user starts a QR scan. The photo library picker needs no library permission.

The iOS app also has photo library read and microphone reasons, but it never asks for these permissions. App Store Connect can reject a build without them, because the linked camera and image picker code calls their permission APIs.
