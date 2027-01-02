import type { MachineSessionFoldersPort } from "../../../ports/session-folders-port";
import type { BrowserVideoPort } from "../../../ports/browser-video-port";
import { createBrowserTabFiles } from "../../../adapters/browser/files/browser-tab-files";
import { Cause, Effect } from "effect";
import { createBrowserScreenshotFileStore } from "../../../adapters/browser/files/browser-screenshot-file-store";
import {
  createBrowserSitePermissionFileStore,
  createBrowserTabFileStore,
} from "../../../adapters/browser/files/browser-file-stores";
import { createServerBrowserOwnerAccess } from "../../../adapters/runner-link/runner-side/server-browser-owners";
import {
  createServerWorkspaceSettingsReads,
  type RunnerLocalCheckouts,
} from "../../../adapters/runner-link/runner-side/server-reads";
import type { RunnerAttachments } from "../../../application/attachments/local-attachment-service";
import { createBrowserService } from "../../../application/browser/browser-service";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import { errorMessage } from "../../../effect/host-errors";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import type { WorktreeBasesPort } from "../../../ports/worktree-bases-port";
import { createBrowserOperationHandlers } from "../../../interface/runner-link/runner/browser-operation-handlers";
import { createBrowserCommandHandlers } from "../../../interface/commands/browser-command-handlers";
import type { BrowserAutomationPort } from "../../../ports/browser-automation-port";
import type { BrowserEnginePort } from "../../../ports/browser-engine-port";
import { type HostLifecycleLogger, writeHostLifecycleLog } from "../../host-lifecycle";
import { createNodeHtmlPreviewServices } from "./node-html-preview-services";

/** The browser engine of the shell and the files of the browser and the HTML previews. */
export type NodeRunnerBrowserPorts = {
  engine: BrowserEnginePort;
  video: BrowserVideoPort | undefined;
  automation: BrowserAutomationPort;
  /** The config root of the runner. It holds the browser files and the HTML previews. */
  configRoot: string;
  lifecycleLogger: HostLifecycleLogger;
};

const failureText = (cause: unknown): string =>
  Cause.isCause(cause) ? Cause.pretty(cause) : errorMessage(cause);

/**
 * The browser and the HTML previews of the runner. The server checks tab owners and reads the
 * workspace settings for them. Browser events go to the clients of the server as host events.
 */
export const createBrowserRunnerServices = (
  link: Pick<ServerLinkPort, "displayName" | "server" | "publishHostEvent">,
  machine: RunnerLocalCheckouts & {
    worktreeBases: WorktreeBasesPort;
    sessionFolders: MachineSessionFoldersPort;
    workspaceTools: {
      localAttachments: import("../../../ports/local-attachment-port").LocalAttachmentPort;
    };
    browser: NodeRunnerBrowserPorts;
  },
  runnerId: string,
  attachments: Pick<RunnerAttachments, "stage" | "stageBytes">,
) => {
  const { engine, automation, configRoot, lifecycleLogger } = machine.browser;
  const browserService = createBrowserService({
    video: machine.browser.video,
    runnerId,
    runnerName: () => link.displayName,
    engine,
    files: createBrowserTabFiles(
      () => machine.workspaceTools.localAttachments.stageDirectory(),
      engine.kind === "electron_webview",
      attachments.stageBytes,
    ),
    automation,
    sitePermissions: createBrowserSitePermissionFileStore({ configRoot }),
    screenshots: createBrowserScreenshotFileStore({ configRoot }),
    savedTabs: createBrowserTabFileStore({ configRoot, engineKind: engine.kind }),
    ownerAccess: createServerBrowserOwnerAccess(link.server),
    stageImage: (base64Png, name) =>
      attachments.stage({ base64Data: base64Png, name }).pipe(
        Effect.mapError(
          (cause) =>
            new BrowserServiceError({
              code: "browser_action_failed",
              operation: "browser.annotation.stage_image",
              message: `Could not save the annotation image: ${cause.message}`,
              cause,
            }),
        ),
      ),
    publish: (event) =>
      link.publishHostEvent({ channel: "openducktor://browser-event", payload: event }),
    reportFailure: (operation, cause) => {
      Effect.runFork(
        writeHostLifecycleLog(
          lifecycleLogger,
          "error",
          `Browser ${operation} failed: ${failureText(cause)}`,
        ).pipe(Effect.ignore),
      );
    },
  });
  const previews = createNodeHtmlPreviewServices(configRoot, {
    workspaceSettingsService: createServerWorkspaceSettingsReads(link.server, machine),
    worktreeBases: machine.worktreeBases,
    sessionFolders: machine.sessionFolders,
  });
  return {
    /** The transports connect the browser clients and DevTools to this service directly. */
    browserService,
    /** The MCP bridge of the runner publishes the HTML previews of its callers here. */
    previews: previews.service,
    operations: createBrowserOperationHandlers(browserService, previews.store),
    commands: {
      ...createBrowserCommandHandlers(browserService),
      ...previews.handlers,
    },
    shutdown: () => browserService.dispose(),
  };
};
