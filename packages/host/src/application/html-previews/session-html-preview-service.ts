import {
  isNoProjectWorkspace,
  ODT_HTML_PREVIEW_MAX_STORED_BYTES,
  odtHtmlPreviewByteSize,
  type OdtPublishHtmlInput,
  type OdtPublishHtmlResult,
  type SessionHtmlPreviewReadRequest,
  type SessionHtmlPreviewReadResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import { HostValidationError, type HostError } from "../../effect/host-errors";
import type { HtmlPreviewFilePort } from "../../ports/html-preview-file-port";
import type { MachineSessionFoldersPort } from "../../ports/session-folders-port";
import type {
  SessionHtmlPreviewStorePort,
  SessionHtmlPreviewStoreReadError,
  SessionHtmlPreviewStoreWriteError,
} from "../../ports/session-html-preview-store-port";
import type { WorktreeBasesPort } from "../../ports/worktree-bases-port";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-service";
import { inlineLocalHtmlPreviewImages } from "./html-preview-image-inliner";
import { rewriteHtmlPreviewViewportHeights } from "./html-preview-viewport-heights";

export type SessionHtmlPreviewPublishError =
  | HostError
  | HostValidationError
  | SessionHtmlPreviewStoreWriteError
  | WorkspaceSettingsError;

type SessionHtmlPreviewReadError = SessionHtmlPreviewStoreReadError | WorkspaceSettingsError;

export type SessionHtmlPreviewSource =
  | { readonly kind: "html"; readonly html: string; readonly baseDir?: string | undefined }
  | { readonly kind: "path"; readonly path: string };

/**
 * The HTML previews of the workspaces of a runner. `publish` reads local files, so it runs where
 * the files are. The server checks the caller before it calls `publish`.
 */
export type SessionHtmlPreviewService = {
  publish(input: {
    workspaceId: string;
    title: OdtPublishHtmlInput["title"];
    source: SessionHtmlPreviewSource;
  }): Effect.Effect<OdtPublishHtmlResult, SessionHtmlPreviewPublishError>;
  read(
    input: SessionHtmlPreviewReadRequest,
  ): Effect.Effect<SessionHtmlPreviewReadResult, SessionHtmlPreviewReadError>;
};

export type CreateSessionHtmlPreviewServiceInput = {
  store: SessionHtmlPreviewStorePort;
  filePort: HtmlPreviewFilePort;
  workspaceSettingsService: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  /** The worktree folders of the runner. */
  worktreeBases: Pick<WorktreeBasesPort, "managedBase">;
  sessionFolders: Pick<MachineSessionFoldersPort, "root">;
};

export const createSessionHtmlPreviewService = ({
  store,
  filePort,
  workspaceSettingsService,
  worktreeBases,
  sessionFolders,
}: CreateSessionHtmlPreviewServiceInput): SessionHtmlPreviewService => {
  /** The folders that hold the files of a preview: the checkout and its worktrees. */
  const readWorkspaceRoots = (workspaceId: string) =>
    Effect.gen(function* () {
      if (isNoProjectWorkspace(workspaceId)) return [yield* sessionFolders.root()];
      const repoConfig = yield* workspaceSettingsService.getLocalRepoConfig(workspaceId);
      const { repoPath, worktreeBasePath } = yield* requireCheckout(repoConfig);
      return [repoPath, worktreeBases.managedBase({ workspaceId, worktreeBasePath })];
    });
  return {
    publish: ({ workspaceId, title, source }) =>
      Effect.gen(function* () {
        const workspaceRoots = yield* readWorkspaceRoots(workspaceId);
        const { html: rawHtml, baseDir } =
          source.kind === "path"
            ? yield* filePort.readHtmlFile(source.path, workspaceRoots)
            : source;
        if (source.kind === "html" && baseDir !== undefined) {
          yield* filePort.validateImageBaseDir(baseDir, workspaceRoots);
        }

        const inlinedHtml = yield* inlineLocalHtmlPreviewImages(
          rewriteHtmlPreviewViewportHeights(rawHtml),
          workspaceRoots,
          filePort,
          baseDir,
        );
        const byteSize = odtHtmlPreviewByteSize(inlinedHtml);
        if (byteSize <= 0 || byteSize > ODT_HTML_PREVIEW_MAX_STORED_BYTES) {
          return yield* new HostValidationError({
            field: "html",
            message: `html must be between 1 and ${ODT_HTML_PREVIEW_MAX_STORED_BYTES} bytes of UTF-8.`,
          });
        }

        const previewId = crypto.randomUUID();
        yield* store.save({
          workspaceId,
          previewId,
          html: inlinedHtml,
        });

        return {
          htmlPreview: {
            previewId,
            title,
            byteSize,
          },
        };
      }),

    read: ({ workspaceId, previewId }) => store.read({ workspaceId, previewId }),
  };
};
