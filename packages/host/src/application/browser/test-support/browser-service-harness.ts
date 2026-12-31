import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import {
  type BrowserHostEvent,
  type BrowserTabOwner,
  type BrowserTabSummary,
} from "@openducktor/contracts";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import { Effect } from "effect";
import { HostOperationError, HostResourceError } from "../../../effect/host-errors";
import type {
  BrowserAutomationPage,
  BrowserAutomationPort,
} from "../../../ports/browser-automation-port";
import type { BrowserEnginePort } from "../../../ports/browser-engine-port";
import type { BrowserScreenshotStorePort } from "../../../ports/browser-screenshot-store-port";
import type {
  BrowserSitePermissionFile,
  BrowserSitePermissionPort,
} from "../../../ports/browser-site-permission-port";
import type {
  BrowserSavedTab,
  BrowserSavedTabsFile,
  BrowserTabStorePort,
} from "../../../ports/browser-tab-store-port";
import { createBrowserEngineTestDouble } from "../../../test-support/browser-engine-test-double";
import { createBrowserOwnerAccess } from "../browser-owner-access";
import { createBrowserService } from "../browser-service";
import { taskCardFixture } from "../../../test-support/task-card-fixture";
import { repoConfigFixture } from "../../../test-support/repo-config-fixture";
import { workspaceSessionRecord } from "../../../test-support/workspace-session-fixture";

export const taskOwner: Extract<BrowserTabOwner, { kind: "task" }> = {
  kind: "task",
  workspaceId: "workspace-1",
  taskId: "task-1",
};

export const sessionOwner: BrowserTabOwner = {
  kind: "workspace_session",
  workspaceId: "workspace-1",
  sessionId: "session-1",
};

const repoConfig = repoConfigFixture({
  workspaceId: "workspace-1",
  workspaceName: "Workspace",
});

const unusedAutomation: BrowserAutomationPort = {
  connect: () => Effect.die(new Error("The automation client is not used in this test.")),
};

/** Builds a browser service with in-memory owners and storage and a page-less engine double. */
export const createBrowserServiceHarness = (
  input: {
    engine?: Partial<BrowserEnginePort>;
    archivedSessions?: string[];
    /** The IDs of session drafts, which have no saved record. */
    draftSessions?: string[];
    /** Runs before each task lookup, so a test can hold an owner check. */
    beforeTaskLookup?: Effect.Effect<void>;
    /** Runs before each read of saved site permissions, so a test can hold it. */
    beforeSitePermissionRead?: Effect.Effect<void>;
    /** The saved tabs of the last run. */
    savedTabs?: BrowserSavedTab[];
    /** The automation client of agent calls. */
    automation?: BrowserAutomationPort;
    /** The saved tab file cannot be read. */
    savedTabsUnreadable?: boolean;
  } = {},
) => {
  const engineDouble = createBrowserEngineTestDouble(input.engine);
  const events: BrowserHostEvent[] = [];
  const sitePermissionFiles = new Map<string, BrowserSitePermissionFile>();
  const knownTasks = new Set(["task-1", "task-2"]);
  const archived = new Set(input.archivedSessions ?? []);
  const sitePermissions: BrowserSitePermissionPort = {
    read: (workspaceId) =>
      (input.beforeSitePermissionRead ?? Effect.void).pipe(
        Effect.andThen(() =>
          Effect.succeed(sitePermissionFiles.get(workspaceId) ?? { version: 1, sites: {} }),
        ),
      ),
    write: (workspaceId, file) =>
      Effect.sync(() => void sitePermissionFiles.set(workspaceId, file)),
    remove: (workspaceId) => Effect.sync(() => void sitePermissionFiles.delete(workspaceId)),
  };
  const savedFile: BrowserSavedTabsFile = { version: 1, tabs: input.savedTabs ?? [] };
  const tabFile = { current: savedFile, writes: 0, failWrites: false };
  const savedTabs: BrowserTabStorePort = {
    path: "/config/browser/chrome_for_testing-tabs.json",
    read: () =>
      input.savedTabsUnreadable
        ? Effect.fail(
            new HostOperationError({ operation: "test.read", message: "Unexpected token." }),
          )
        : Effect.succeed(tabFile.current),
    write: (file) =>
      Effect.suspend(() => {
        tabFile.writes += 1;
        if (tabFile.failWrites) {
          return Effect.fail(
            new HostOperationError({ operation: "test.write", message: "The disk is full." }),
          );
        }
        tabFile.current = file;
        return Effect.void;
      }),
  };
  const savedScreenshots: Array<{ workspaceId: string; png: Uint8Array }> = [];
  const removedScreenshotWorkspaces: string[] = [];
  const screenshots = { saved: savedScreenshots, removed: removedScreenshotWorkspaces };
  const screenshotStore: BrowserScreenshotStorePort = {
    save: (workspaceId, png) =>
      Effect.sync(() => {
        screenshots.saved.push({ workspaceId, png });
        return `file:///config/browser/screenshots/${workspaceId}/shot-${screenshots.saved.length}.png`;
      }),
    removeWorkspace: (workspaceId) => Effect.sync(() => void screenshots.removed.push(workspaceId)),
  };
  let nextId = 0;
  const service = createBrowserService({
    files: {
      stage: () => Effect.die("Unexpected upload"),
      discard: () => Effect.void,
      upload: (_, paths) => Effect.succeed(paths),
      close: () => Effect.void,
    },
    runnerId: TEST_RUNNER_ID,
    engine: engineDouble.engine,
    automation: input.automation ?? unusedAutomation,
    sitePermissions,
    savedTabs,
    screenshots: screenshotStore,
    ownerAccess: createBrowserOwnerAccess({
      runnerId: TEST_RUNNER_ID,
      settings: { getLocalRepoConfig: () => Effect.succeed(repoConfig) },
      git: { canonicalizePath: (path) => Effect.succeed(path) },
      tasks: {
        getTask: ({ taskId }) =>
          (input.beforeTaskLookup ?? Effect.void).pipe(
            Effect.andThen(() =>
              knownTasks.has(taskId)
                ? Effect.succeed(
                    taskCardFixture({
                      runnerId: TEST_RUNNER_ID,
                      artifactSummary: emptyArtifactSummary(),
                      id: taskId,
                      title: "Task",
                      status: "in_progress",
                      issueType: "task",
                      createdAt: "2026-01-01T00:00:00.000Z",
                      updatedAt: "2026-01-01T00:00:00.000Z",
                    }),
                  )
                : Effect.fail(
                    new HostResourceError({
                      resource: "task",
                      message: `Task ${taskId} was not found.`,
                    }),
                  ),
            ),
          ),
      },
      workspaceSessions: {
        get: ({ sessionId }) =>
          input.draftSessions?.includes(sessionId)
            ? Effect.fail(
                new HostResourceError({
                  resource: sessionId,
                  message: `Workspace Session ${sessionId} was not found.`,
                }),
              )
            : Effect.succeed(
                workspaceSessionRecord(sessionId, {
                  archivedAt: archived.has(sessionId) ? 2 : null,
                }),
              ),
      },
    }),
    stageImage: () => Effect.succeed({ path: "/tmp/annotation.png" }),
    publish: (event) => events.push(event),
    reportFailure: () => {},
    newId: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`,
  });
  return { service, engine: engineDouble, events, sitePermissionFiles, tabFile, screenshots };
};

export const tabId = (index: number): string =>
  `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** The summary of a live user tab of `taskOwner` that is not shared. */
export const tabSummary = (change: Partial<BrowserTabSummary> = {}): BrowserTabSummary => ({
  runnerId: TEST_RUNNER_ID,
  tabId: tabId(1),
  revision: 1,
  owner: taskOwner,
  createdBy: "user",
  shared: false,
  openerTabId: null,
  surface: "panel",
  page: "host",
  started: true,
  live: true,
  url: "http://localhost:3000/",
  title: null,
  favicon: null,
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: null,
  prompts: [],
  downloads: [],
  agentActive: false,
  viewport: null,
  ...change,
});

/** Waits until background jobs of the service reach a state that a test can see. */
export const waitUntil = async (condition: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("The expected state did not come in time.");
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** A tab of the last run. The default is an agent tab, whose first agent action gives it a page. */
export const savedTab = (change: Partial<BrowserSavedTab> = {}): BrowserSavedTab => ({
  tabId: tabId(1),
  owner: taskOwner,
  url: "http://localhost:3000/",
  title: "App",
  createdBy: "agent",
  shared: false,
  ...change,
});

/** The request that opens the user tab `index`. */
export const openInput = (
  owner: BrowserTabOwner,
  index: number,
  address: string | null = null,
) => ({ runnerId: TEST_RUNNER_ID, owner, tabId: tabId(index), address });

const unusedPageCall = () => Effect.die(new Error("The test does not use this page call."));

/** A page of the automation client. A call that the test does not give fails. */
export const automationPageDouble = (
  calls: Partial<BrowserAutomationPage> = {},
): BrowserAutomationPage => ({
  snapshot: unusedPageCall,
  elementPoint: unusedPageCall,
  click: unusedPageCall,
  hover: unusedPageCall,
  fill: unusedPageCall,
  press: unusedPageCall,
  selectOptions: unusedPageCall,
  scrollIntoView: unusedPageCall,
  scrollBy: unusedPageCall,
  screenshot: unusedPageCall,
  waitFor: unusedPageCall,
  close: () => Effect.void,
  ...calls,
});
