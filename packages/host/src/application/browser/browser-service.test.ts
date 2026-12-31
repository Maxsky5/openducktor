import { createBrowserPageSessionTestDouble } from "../../test-support/browser-page-session-test-double";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, test } from "bun:test";
import { BROWSER_TAB_LIMIT, type BrowserTabOwner } from "@openducktor/contracts";
import { Deferred, Effect, Exit } from "effect";
import { BrowserEngineError, type BrowserEngineEvent } from "../../ports/browser-engine-port";
import {
  backgroundStep,
  createBackgroundOperationProgress,
  CurrentBackgroundOperation,
  operationFailure,
} from "../operation-progress/background-operation-progress";
import { closeOwnerBrowserTabs } from "./browser-owner-cleanup";
import {
  createBrowserServiceHarness,
  openInput,
  savedTab,
  waitUntil,
  sessionOwner,
  tabId,
  taskOwner,
} from "./test-support/browser-service-harness";

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

/** A popup window that the page of tab 1 opens. */
const popupOpened = (
  change: Partial<Extract<BrowserEngineEvent, { type: "popup_opened" }>> = {},
): BrowserEngineEvent => ({
  type: "popup_opened",
  openerTabId: tabId(1),
  tabId: tabId(2),
  url: "https://example.com/",
  surface: "popup_window",
  keepsOpener: true,
  viewport: null,
  ...change,
});

const upserted = (events: ReturnType<typeof createBrowserServiceHarness>["events"]) =>
  events.flatMap((event) => (event.type === "tab_upserted" ? [event.tab] : []));

describe("browser service tabs", () => {
  test("Retry reconnects an existing page after attachment failed", async () => {
    const { service, engine, events } = createBrowserServiceHarness();
    const input = openInput(taskOwner, 1);
    await run(service.openTab(input));
    engine.emit({ type: "tab_attached", tabId: input.tabId });
    await waitUntil(() => !!upserted(events).at(-1)?.error);
    const { session } = createBrowserPageSessionTestDouble();
    engine.engine.openSession = () => Effect.succeed(session);
    const tab = await run(service.startTab({ tabId: input.tabId }));
    expect(tab).toMatchObject({ live: true, error: null });
    expect(engine.created).toEqual([input.tabId]);
    await run(service.dispose());
  });

  test("a live user tab starts the install, survives a Chrome exit and stays out of the web frame file", async () => {
    let installs = 0;
    const { service, engine, tabFile, events } = createBrowserServiceHarness({
      engine: {
        defaultUserPage: "frame",
        kind: "chrome_for_testing",
        installer: {
          start: () =>
            Effect.sync(() => {
              installs++;
            }),
          cancel: () => Effect.void,
        },
      },
    });
    engine.setState({ kind: "not_installed", downloadBytes: 100, version: "123" });
    const input = openInput(taskOwner, 1);
    const waiting = await run(service.openTab({ ...input, page: "host" }));
    expect(waiting).toMatchObject({ page: "host", started: false });
    await waitUntil(() => installs === 1);
    expect(engine.created).toEqual([]);
    engine.setState({ kind: "ready", engine: "chrome_for_testing" });
    engine.emit({ type: "state_changed", state: engine.engine.state() });
    await waitUntil(() => upserted(events).some((tab) => tab.started));
    engine.emit({
      type: "download_updated",
      tabId: input.tabId,
      download: {
        downloadId: crypto.randomUUID(),
        fileName: "report.txt",
        url: "https://example.com/report.txt",
        state: "in_progress",
        receivedBytes: 1,
        totalBytes: 2,
        error: null,
      },
    });
    await waitUntil(() => upserted(events).at(-1)?.downloads.length === 1);
    engine.emit({ type: "tab_detached", tabId: input.tabId, error: "Chrome exited" });
    await waitUntil(() =>
      upserted(events).some((tab) => tab.error?.message === "Chrome exited" && !tab.started),
    );
    await run(service.startTab({ tabId: input.tabId }));
    expect(upserted(events).at(-1)?.downloads[0]).toMatchObject({
      state: "failed",
      error: "Chrome exited",
    });
    expect(engine.created).toEqual([input.tabId, input.tabId]);
    await run(service.openTab(openInput(taskOwner, 2)));
    await run(service.dispose());
    expect(tabFile.current.tabs.map((tab) => tab.tabId)).toEqual([tabId(2)]);
  });
  test("opens a user tab and turns a local address into an http URL", async () => {
    const { service, engine, events } = createBrowserServiceHarness();

    const tab = await run(service.openTab(openInput(taskOwner, 1, "localhost:5173/app")));

    expect(tab).toMatchObject({
      tabId: tabId(1),
      createdBy: "user",
      shared: false,
      live: false,
      url: "http://localhost:5173/app",
      owner: taskOwner,
    });
    expect(engine.created).toEqual([tabId(1)]);
    expect(upserted(events).map((summary) => summary.tabId)).toEqual([tabId(1)]);
  });

  test("opens a frame tab with no page and no installed browser, and saves the frame state", async () => {
    const { service, engine, tabFile } = createBrowserServiceHarness({
      engine: {
        defaultUserPage: "frame",
        state: () => ({ kind: "not_installed", version: "1", downloadBytes: 10 }),
      },
    });

    const tab = await run(service.openTab(openInput(taskOwner, 1, "localhost:5173")));
    await run(
      service.reportFrameState({
        runnerId: TEST_RUNNER_ID,
        tabId: tabId(1),
        url: "http://localhost:5173/settings",
        title: "Settings",
        favicon: null,
        loading: false,
        canGoBack: true,
        canGoForward: false,
        error: null,
      }),
    );

    expect(tab).toMatchObject({ started: false, live: false, url: "http://localhost:5173/" });
    expect(engine.created).toEqual([]);
    expect((await run(service.listTabs()))[0]).toMatchObject({
      url: "http://localhost:5173/settings",
      title: "Settings",
      canGoBack: true,
    });
    await waitUntil(() => tabFile.current.tabs[0]?.url === "http://localhost:5173/settings");
    expect(tabFile.current.tabs[0]?.title).toBe("Settings");
  });

  test("a frame page cannot start a host page or be shared with agents", async () => {
    const { service, engine } = createBrowserServiceHarness({
      engine: { defaultUserPage: "frame" },
    });
    const tab = await run(service.openTab(openInput(taskOwner, 1)));

    const started = await failure(service.startTab({ tabId: tabId(1) }));
    const shared = await failure(
      service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }),
    );

    expect(tab).toMatchObject({ page: "frame", started: false, shared: false });
    expect(started.message).toBe(
      "This tab shows its page in a frame of the app, so it has no page to start.",
    );
    expect(shared.message).toBe(
      "This tab shows its page in a frame of the app, which agents cannot reach.",
    );
    expect(engine.created).toEqual([]);
  });

  test("a tab with a host page refuses frame state", async () => {
    const { service } = createBrowserServiceHarness();
    await run(service.openTab(openInput(taskOwner, 1)));

    const error = await failure(
      service.reportFrameState({
        runnerId: TEST_RUNNER_ID,
        tabId: tabId(1),
        url: "http://localhost:5173/",
        title: null,
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null,
      }),
    );

    expect(error).toMatchObject({ code: "browser_invalid_input" });
    expect((await run(service.listTabs()))[0]?.url).toBe("about:blank");
  });

  test("opens a blank tab when the address is empty", async () => {
    const { service } = createBrowserServiceHarness();

    const tab = await run(service.openTab(openInput(taskOwner, 1)));

    expect(tab.url).toBe("about:blank");
  });

  test("refuses other schemes and text that is not an address", async () => {
    const { service, engine } = createBrowserServiceHarness();

    const scheme = await failure(service.openTab(openInput(taskOwner, 1, "file:///etc/passwd")));
    const text = await failure(service.openTab(openInput(taskOwner, 2, "what is react")));

    expect(scheme).toMatchObject({ code: "browser_scheme_refused" });
    expect(scheme.message).toContain("file");
    expect(text).toMatchObject({ code: "browser_invalid_address" });
    expect(engine.created).toEqual([]);
  });

  test("fails with an install message while the browser is not installed", async () => {
    const { service, engine } = createBrowserServiceHarness({
      engine: { state: () => ({ kind: "not_installed", version: "1", downloadBytes: 10 }) },
    });

    const error = await failure(service.openTab(openInput(taskOwner, 1)));

    expect(error).toMatchObject({ code: "browser_not_ready" });
    expect(error.message).toContain("The next agent browser tool installs it");
    expect(engine.created).toEqual([]);
  });

  test("names the window problem when no Electron window can show tabs", async () => {
    const { service } = createBrowserServiceHarness({
      engine: { state: () => ({ kind: "no_window" }) },
    });

    const error = await failure(service.openTab(openInput(taskOwner, 1)));

    expect(error).toMatchObject({ code: "browser_no_window" });
  });

  test("refuses a missing task and an archived Workspace Session", async () => {
    const { service } = createBrowserServiceHarness({ archivedSessions: ["session-1"] });

    const task = await failure(service.openTab(openInput({ ...taskOwner, taskId: "missing" }, 1)));
    const session = await failure(service.openTab(openInput(sessionOwner, 2)));

    expect(task).toMatchObject({ code: "browser_owner_unavailable" });
    expect(session).toMatchObject({ code: "browser_owner_unavailable" });
    expect(session.message).toContain("archived");
  });

  test("opens a page for a draft without a saved session, but not for an archived session", async () => {
    const { service } = createBrowserServiceHarness({
      archivedSessions: ["archived"],
      draftSessions: ["draft-1"],
    });
    const ownerOf = (sessionId: string): BrowserTabOwner => ({
      kind: "workspace_session",
      workspaceId: "workspace-1",
      sessionId,
    });
    const draftOwner = ownerOf("draft-1");

    expect(await failure(service.openTab(openInput(draftOwner, 1)))).toMatchObject({
      code: "browser_owner_unavailable",
    });
    expect(await run(service.openTab({ ...openInput(draftOwner, 1), draft: true }))).toMatchObject({
      owner: draftOwner,
    });
    const archived = await failure(
      service.openTab({
        ...openInput(ownerOf("archived"), 2),
        draft: true,
      }),
    );
    expect(archived.message).toContain("archived");
  });

  test("a cleanup of an owner also closes a tab that is still opening", async () => {
    const ownerCheck = Deferred.makeUnsafe<void>();
    const { service } = createBrowserServiceHarness({
      beforeTaskLookup: Deferred.await(ownerCheck),
    });
    const opened = run(service.openTab(openInput(taskOwner, 1)));
    await Bun.sleep(0);
    let cleaned = false;
    const cleanup = run(service.closeOwnerTabs(taskOwner)).then((closed) => {
      cleaned = true;
      return closed;
    });
    await Bun.sleep(0);
    expect(cleaned).toBe(false);

    await run(Deferred.succeed(ownerCheck, undefined));
    await opened;
    expect(await cleanup).toBe(true);
    expect(await run(service.listTabs())).toEqual([]);
  });

  test("allows 8 tabs for each owner and names the limit", async () => {
    const { service } = createBrowserServiceHarness();
    for (let index = 1; index <= BROWSER_TAB_LIMIT; index += 1) {
      await run(service.openTab(openInput(taskOwner, index)));
    }

    const error = await failure(service.openTab(openInput(taskOwner, 99)));
    const otherOwner = await run(
      service.openTab(openInput({ ...taskOwner, taskId: "task-2" }, 100)),
    );

    expect(error).toMatchObject({ code: "browser_tab_limit" });
    expect(error.message).toContain("8");
    expect(otherOwner.tabId).toBe(tabId(100));
  });

  test("saves each tab with its URL, title, creator, and sharing, and forgets it on close", async () => {
    const { service, tabFile } = createBrowserServiceHarness();
    await run(service.openTab(openInput(taskOwner, 1, "localhost:3000/app")));
    await run(service.openTab(openInput(taskOwner, 2)));
    await run(service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }));

    await waitUntil(() => tabFile.current.tabs.some((tab) => tab.shared));
    expect(tabFile.current.tabs).toEqual([
      {
        tabId: tabId(1),
        owner: taskOwner,
        url: "http://localhost:3000/app",
        title: null,
        createdBy: "user",
        shared: true,
      },
      // A blank page cannot load again, so the saved URL stays empty.
      { tabId: tabId(2), owner: taskOwner, url: "", title: null, createdBy: "user", shared: false },
    ]);

    await run(service.closeTab(tabId(1)));
    await waitUntil(() => tabFile.current.tabs.length === 1);
    expect(tabFile.current.tabs.map((tab) => tab.tabId)).toEqual([tabId(2)]);
  });

  test("brings saved tabs back without a page until they start", async () => {
    const { service, engine, tabFile } = createBrowserServiceHarness({
      savedTabs: [
        savedTab(),
        savedTab({ tabId: tabId(2), url: "", title: null, createdBy: "user", shared: true }),
      ],
    });

    const listed = await run(service.listTabs());

    expect(listed).toMatchObject([
      {
        tabId: tabId(1),
        started: false,
        live: false,
        url: "http://localhost:3000/",
        title: "App",
      },
      { tabId: tabId(2), started: false, url: "about:blank", createdBy: "user", shared: true },
    ]);
    expect(engine.created).toEqual([]);

    const started = await run(service.startTab({ tabId: tabId(1) }));
    const again = await run(service.startTab({ tabId: tabId(1) }));

    expect(started).toMatchObject({ started: true, error: null });
    expect(again.revision).toBe(started.revision);
    expect(engine.created).toEqual([tabId(1)]);
    // Loading the saved tabs and starting one change no saved field.
    expect(tabFile.writes).toBe(0);
  });

  test("two starts of one saved tab at the same time create its page once", async () => {
    const release = Deferred.makeUnsafe<void>();
    const { service, engine } = createBrowserServiceHarness({
      beforeTaskLookup: Deferred.await(release),
      savedTabs: [savedTab({ url: "", title: null, createdBy: "user" })],
    });

    const first = run(service.startTab({ tabId: tabId(1) }));
    const second = run(service.startTab({ tabId: tabId(1) }));
    Deferred.doneUnsafe(release, Exit.void);

    await Promise.all([first, second]);
    expect(engine.created).toEqual([tabId(1)]);
  });

  test("a start that fails shows the failure in the tab, and the tab does not start", async () => {
    const { service } = createBrowserServiceHarness({
      archivedSessions: ["session-1"],
      savedTabs: [savedTab({ owner: sessionOwner, title: null, createdBy: "user" })],
    });

    const error = await failure(service.startTab({ tabId: tabId(1) }));
    const [tab] = await run(service.listTabs());

    expect(error).toMatchObject({ code: "browser_owner_unavailable" });
    expect(tab).toMatchObject({
      started: false,
      error: { kind: "load_failed", url: "http://localhost:3000/", message: error.message },
    });
  });

  test("saved tabs count toward the tab limit of their owner", async () => {
    const { service } = createBrowserServiceHarness({
      savedTabs: Array.from({ length: BROWSER_TAB_LIMIT }, (_, index) =>
        savedTab({ tabId: tabId(index + 1), url: "", title: null, createdBy: "user" }),
      ),
    });

    const error = await failure(service.openTab(openInput(taskOwner, 99)));

    expect(error).toMatchObject({ code: "browser_tab_limit" });
  });

  test("a saved tab file that cannot be read fails tab use with the file path and is never replaced", async () => {
    const { service, tabFile } = createBrowserServiceHarness({ savedTabsUnreadable: true });

    const listed = await failure(service.listTabs());
    const opened = await failure(service.openTab(openInput(taskOwner, 1)));

    expect(listed.message).toContain("/config/browser/chrome_for_testing-tabs.json");
    expect(listed.message).toContain("Fix or delete the file");
    expect(opened.message).toBe(listed.message);
    expect(tabFile.writes).toBe(0);
  });

  test("reports a failed save once, and the next change saves again", async () => {
    const { service, events, tabFile } = createBrowserServiceHarness();
    tabFile.failWrites = true;
    await run(service.openTab(openInput(taskOwner, 1)));
    await run(service.openTab(openInput(taskOwner, 2)));
    await waitUntil(() => tabFile.writes >= 2);

    const notices = events.filter((event) => event.type === "tabs_not_saved");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ message: expect.stringContaining("The disk is full.") });

    tabFile.failWrites = false;
    await run(service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }));
    await waitUntil(() => tabFile.current.tabs.length === 2);
    expect(tabFile.current.tabs[0]).toMatchObject({ tabId: tabId(1), shared: true });
  });

  test("closes a tab and its popup windows and publishes the close", async () => {
    const { service, engine, events } = createBrowserServiceHarness();
    await run(service.openTab(openInput(taskOwner, 1)));
    engine.emit(popupOpened());

    await run(service.closeTab(tabId(1)));

    expect(engine.closed).toEqual([tabId(1), tabId(2)]);
    expect(
      events.filter((event) => event.type === "tab_closed").map((event) => event.tabId),
    ).toEqual([tabId(1), tabId(2)]);
    expect(await run(service.listTabs())).toEqual([]);
  });

  test("removes a tab whose page closed by itself, with its popup windows", async () => {
    const { service, engine, events } = createBrowserServiceHarness();
    await run(service.openTab(openInput(taskOwner, 1)));
    engine.emit(popupOpened());

    engine.emit({ type: "tab_ended", tabId: tabId(1) });
    await waitUntil(() => events.filter((event) => event.type === "tab_closed").length === 2);

    // The engine close of the ended tab frees what the engine keeps for it, such as downloads.
    expect(engine.closed).toEqual([tabId(1), tabId(2)]);
    expect(await run(service.listTabs())).toEqual([]);
  });

  test("closes a tab that the engine no longer knows", async () => {
    const { service, events } = createBrowserServiceHarness({
      engine: {
        closeTab: (closedTabId) =>
          Effect.fail(
            new BrowserEngineError({
              code: "tab_not_found",
              operation: "test.closeTab",
              message: `Browser tab ${closedTabId} does not exist.`,
              tabId: closedTabId,
            }),
          ),
      },
    });
    await run(service.openTab(openInput(taskOwner, 1)));

    await run(service.closeTab(tabId(1)));

    expect(events.some((event) => event.type === "tab_closed")).toBe(true);
    expect(await run(service.listTabs())).toEqual([]);
  });

  test("shares only user tabs", async () => {
    const { service, engine } = createBrowserServiceHarness({
      savedTabs: [savedTab({ tabId: tabId(3), createdBy: "agent" })],
    });
    await run(service.openTab(openInput(taskOwner, 1)));
    engine.emit(popupOpened({ surface: "panel", keepsOpener: true }));

    const shared = await run(
      service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }),
    );

    expect(shared.shared).toBe(true);
    expect(
      await failure(service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(3), shared: true })),
    ).toMatchObject({
      code: "browser_invalid_input",
      message: "Only user tabs can be shared. Agents can always use their own tabs.",
    });
    const popup = (await run(service.listTabs())).find((tab) => tab.tabId === tabId(2));
    expect(popup).toMatchObject({ createdBy: "user", shared: false, openerTabId: tabId(1) });
  });
});

describe("browser service popups and engine events", () => {
  const openFullOwner = async (harness: ReturnType<typeof createBrowserServiceHarness>) => {
    for (let index = 1; index <= BROWSER_TAB_LIMIT; index += 1) {
      await run(harness.service.openTab(openInput(taskOwner, index)));
    }
  };

  test("gives a popup the owner, creator, and sharing of its opener", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    await run(
      harness.service.setShared({ runnerId: TEST_RUNNER_ID, tabId: tabId(1), shared: true }),
    );

    harness.engine.emit(popupOpened({ surface: "panel", keepsOpener: false }));

    const popup = (await run(harness.service.listTabs())).find((tab) => tab.tabId === tabId(2));
    expect(popup).toMatchObject({
      createdBy: "user",
      shared: true,
      openerTabId: null,
      surface: "panel",
      owner: { taskId: "task-1" },
    });
  });

  test("closes a popup at the tab limit and tells the opener", async () => {
    const harness = createBrowserServiceHarness();
    await openFullOwner(harness);

    harness.engine.emit(popupOpened({ tabId: tabId(50), surface: "panel", keepsOpener: true }));
    await waitUntil(() => harness.engine.closed.length > 0);

    expect(harness.engine.closed).toEqual([tabId(50)]);
    expect(harness.events).toContainEqual({
      type: "notice",
      tabId: tabId(1),
      owner: taskOwner,
      notice: { kind: "popup_limit", limit: BROWSER_TAB_LIMIT },
    });
  });

  test("answers a saved permission at once and asks for an unknown one", async () => {
    const harness = createBrowserServiceHarness();
    harness.sitePermissionFiles.set("workspace-1", {
      version: 1,
      sites: { "http://localhost:3000": { camera: "denied" } },
    });
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    const answers: boolean[] = [];

    harness.engine.emit({
      type: "permission_requested",
      tabId: tabId(1),
      origin: "http://localhost:3000",
      permission: "camera",
      respond: (granted) => answers.push(granted),
      onEnded: () => () => {},
    });
    harness.engine.emit({
      type: "permission_requested",
      tabId: tabId(1),
      origin: "http://localhost:3000",
      permission: "geolocation",
      respond: (granted) => answers.push(granted),
      onEnded: () => () => {},
    });
    await waitUntil(() => answers.length > 0);

    expect(answers).toEqual([false]);
    const prompt = (await run(harness.service.listTabs()))[0]?.prompts[0];
    expect(prompt).toMatchObject({ kind: "permission", permission: "geolocation" });
    await run(
      harness.service.answerPrompt({
        runnerId: TEST_RUNNER_ID,
        tabId: tabId(1),
        promptId: prompt?.promptId ?? "",
        answer: { kind: "permission", allow: true },
      }),
    );
    expect(answers).toEqual([false, true]);
    expect(harness.sitePermissionFiles.get("workspace-1")?.sites["http://localhost:3000"]).toEqual({
      camera: "denied",
      geolocation: "granted",
    });
    const saved = await run(
      harness.service.readSitePermissions({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        origin: "http://localhost:3000",
      }),
    );
    expect(saved.permissions).toEqual([
      { permission: "camera", decision: "denied" },
      { permission: "geolocation", decision: "granted" },
    ]);
  });

  test("a reset ends the live engine grants first, then clears the saved choice", async () => {
    const revoked: Array<[string, string, string | null]> = [];
    let engineFails = false;
    const harness = createBrowserServiceHarness({
      engine: {
        revokeSitePermissions: (workspaceId, origin, permission) =>
          engineFails
            ? Effect.fail(
                new BrowserEngineError({
                  code: "operation_failed",
                  operation: "test.revoke",
                  message: "Chrome is gone.",
                }),
              )
            : Effect.sync(() => void revoked.push([workspaceId, origin, permission])),
      },
    });
    harness.sitePermissionFiles.set("workspace-1", {
      version: 1,
      sites: { "http://localhost:3000": { camera: "granted", geolocation: "granted" } },
    });
    const reset = (permission: "camera" | null) =>
      harness.service.resetSitePermissions({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        origin: "http://localhost:3000",
        permission,
      });

    await run(reset("camera"));
    expect(revoked).toEqual([["workspace-1", "http://localhost:3000", "camera"]]);
    expect(harness.sitePermissionFiles.get("workspace-1")?.sites["http://localhost:3000"]).toEqual({
      geolocation: "granted",
    });

    engineFails = true;
    const failed = await failure(reset(null));
    expect(failed.code).toBe("browser_engine_error");
    expect(failed.message).toContain("Chrome is gone.");
    // The saved choice stays, so the site menu never shows a cleared choice that still works.
    expect(harness.sitePermissionFiles.get("workspace-1")?.sites["http://localhost:3000"]).toEqual({
      geolocation: "granted",
    });
  });

  test("a saved answer behind a slow read reaches the engine before a later reset", async () => {
    const read = Deferred.makeUnsafe<void>();
    const log: string[] = [];
    const harness = createBrowserServiceHarness({
      beforeSitePermissionRead: Deferred.await(read),
      engine: {
        revokeSitePermissions: (_workspaceId, origin, permission) =>
          Effect.sync(() => void log.push(`revoke ${origin} ${permission ?? "all"}`)),
      },
    });
    harness.sitePermissionFiles.set("workspace-1", {
      version: 1,
      sites: { "http://localhost:3000": { camera: "granted" } },
    });
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    const requestCamera = () =>
      harness.engine.emit({
        type: "permission_requested",
        tabId: tabId(1),
        origin: "http://localhost:3000",
        permission: "camera",
        respond: (granted) => void log.push(`respond ${granted}`),
        onEnded: () => () => {},
      });

    requestCamera();
    const reset = run(
      harness.service.resetSitePermissions({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        origin: "http://localhost:3000",
        permission: null,
      }),
    );
    Deferred.doneUnsafe(read, Exit.void);
    await reset;

    expect(log).toEqual(["respond true", "revoke http://localhost:3000 all"]);
    // The read that started before the reset does not bring back the cleared choice.
    requestCamera();
    await waitUntil(() => (Effect.runSync(harness.service.listTabs())[0]?.prompts.length ?? 0) > 0);
    expect(log).toHaveLength(2);
    expect(harness.sitePermissionFiles.get("workspace-1")?.sites).toEqual({});
  });

  test("a second answer to the same prompt fails", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    harness.engine.emit({
      type: "permission_requested",
      tabId: tabId(1),
      origin: "https://example.com",
      permission: "microphone",
      respond: () => {},
      onEnded: () => () => {},
    });
    await waitUntil(() =>
      harness.events.some((event) => event.type === "tab_upserted" && event.tab.prompts.length > 0),
    );
    const promptId = (await run(harness.service.listTabs()))[0]?.prompts[0]?.promptId ?? "";
    const answer = {
      runnerId: TEST_RUNNER_ID,
      tabId: tabId(1),
      promptId,
      answer: { kind: "permission" as const, allow: false },
    };

    await run(harness.service.answerPrompt(answer));
    const error = await failure(harness.service.answerPrompt(answer));

    expect(error).toMatchObject({ code: "browser_prompt_not_found" });
  });

  test("answers subresource certificate errors from accepted hosts and never asks", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    const answers: boolean[] = [];
    const certificateError = (host: string, mainFrame: boolean) =>
      harness.engine.emit({
        type: "certificate_error",
        tabId: tabId(1),
        url: `https://${host}/asset.js`,
        host,
        error: "net::ERR_CERT_AUTHORITY_INVALID",
        mainFrame,
        respond: (proceed) => answers.push(proceed),
      });

    certificateError("cdn.example", false);
    certificateError("dev.local", true);
    const promptId = (await run(harness.service.listTabs()))[0]?.prompts[0]?.promptId ?? "";
    // Proceed saves the exception, then fails to load the page again: the test engine has none.
    await run(
      Effect.ignore(
        harness.service.answerPrompt({
          runnerId: TEST_RUNNER_ID,
          tabId: tabId(1),
          promptId,
          answer: { kind: "certificate", proceed: true },
        }),
      ),
    );
    certificateError("dev.local", false);

    expect(answers).toEqual([false, false, true]);
    const tab = (await run(harness.service.listTabs()))[0];
    expect(tab?.prompts.filter((prompt) => prompt.kind === "certificate")).toEqual([]);
  });

  test("publishes downloads, refused schemes, notifications, and engine state", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));

    harness.engine.emit({
      type: "download_updated",
      tabId: tabId(1),
      download: {
        downloadId: "d1",
        url: "http://localhost/file.zip",
        fileName: "file.zip",
        state: "in_progress",
        receivedBytes: 1,
        totalBytes: 10,
        error: null,
      },
    });
    harness.engine.emit({ type: "scheme_refused", tabId: tabId(1), scheme: "mailto" });
    harness.engine.emit({
      type: "page_notification",
      tabId: tabId(1),
      origin: "http://localhost",
      title: "Build done",
      body: "OK",
    });
    harness.engine.emit({ type: "state_changed", state: { kind: "verifying", version: "1" } });

    expect((await run(harness.service.listTabs()))[0]?.downloads).toHaveLength(1);
    expect(harness.events.map((event) => event.type)).toContain("engine_changed");
    expect(
      harness.events.flatMap((event) => (event.type === "notice" ? [event.notice.kind] : [])),
    ).toEqual(["scheme_refused", "page_notification"]);
  });

  test("removing a workspace closes its tabs and deletes its permissions and screenshots", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    harness.sitePermissionFiles.set("workspace-1", { version: 1, sites: {} });

    await run(harness.service.removeWorkspace("workspace-1"));

    expect(harness.engine.closed).toEqual([tabId(1)]);
    expect(harness.sitePermissionFiles.has("workspace-1")).toBe(false);
    expect(harness.screenshots.removed).toEqual(["workspace-1"]);
  });

  test("removing a workspace closes an opener with its popup window on the first try", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    harness.engine.emit(popupOpened());

    await run(harness.service.removeWorkspace("workspace-1"));

    expect(harness.engine.closed).toEqual([tabId(1), tabId(2)]);
    expect(await run(harness.service.listTabs())).toEqual([]);
  });

  test("closes the tabs of one owner and keeps the tabs of other owners", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));
    await run(harness.service.openTab(openInput(sessionOwner, 2)));

    expect(await run(harness.service.closeOwnerTabs(taskOwner))).toBe(true);
    expect(await run(harness.service.closeOwnerTabs(taskOwner))).toBe(false);

    expect(harness.engine.closed).toEqual([tabId(1)]);
    expect((await run(harness.service.listTabs())).map((tab) => tab.tabId)).toEqual([tabId(2)]);
  });

  test("keeps a closed opener in the progress result when its popup cannot close", async () => {
    const harness = createBrowserServiceHarness({
      engine: {
        closeTab: (id) =>
          id === tabId(2)
            ? Effect.fail(
                new BrowserEngineError({
                  code: "unsupported",
                  operation: "close",
                  message: "The popup could not close.",
                  tabId: id,
                }),
              )
            : Effect.void,
      },
    });
    const { service, engine } = harness;
    await run(service.openTab(openInput(taskOwner, 1)));
    engine.emit(popupOpened());
    const progress = createBackgroundOperationProgress(
      {
        operationId: crypto.randomUUID(),
        hostInstanceId: "host",
        workspace: { workspaceId: taskOwner.workspaceId },
        target: { kind: "task", taskId: taskOwner.taskId },
      },
      () => {},
    );
    const error = await failure(
      backgroundStep(
        { id: "browser-tabs", label: "Close task browser tabs" },
        closeOwnerBrowserTabs(service, [taskOwner], "task_delete"),
      ).pipe(Effect.provideService(CurrentBackgroundOperation, progress)),
    );
    expect(progress.settle(operationFailure("task_delete", error)).steps).toMatchObject([
      {
        state: "failed",
        details: ["Closed 1 browser tab."],
        failure: { message: expect.stringContaining("The popup could not close.") },
      },
    ]);
    expect((await run(service.listTabs())).map((tab) => tab.tabId)).toEqual([tabId(2)]);
  });
});

describe("browser service engine features", () => {
  test("DevTools and popup windows are desktop features", async () => {
    const harness = createBrowserServiceHarness();
    await run(harness.service.openTab(openInput(taskOwner, 1)));

    expect(await failure(harness.service.openDevTools(tabId(1)))).toMatchObject({
      code: "browser_unsupported",
    });
    expect(await failure(harness.service.showPopupWindow(tabId(1)))).toMatchObject({
      code: "browser_unsupported",
    });
  });

  test("an unknown tab fails as not found", async () => {
    const harness = createBrowserServiceHarness();

    expect(await failure(harness.service.closeTab(tabId(9)))).toMatchObject({
      code: "browser_tab_not_found",
    });
  });
});
