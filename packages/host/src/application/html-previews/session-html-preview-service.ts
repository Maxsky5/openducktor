import {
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
import { findHtmlPreviewViewportHeight } from "./html-preview-validation";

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
  createPreviewId?: () => string;
};

export const createSessionHtmlPreviewService = ({
  store,
  filePort,
  workspaceSettingsService,
  worktreeBases,
  createPreviewId = () => crypto.randomUUID(),
}: CreateSessionHtmlPreviewServiceInput): SessionHtmlPreviewService => ({
  publish: ({ workspaceId, title, source }) =>
    Effect.gen(function* () {
      const repoConfig = yield* workspaceSettingsService.getLocalRepoConfig(workspaceId);
      const checkout = yield* requireCheckout(repoConfig);
      const worktreeBase = worktreeBases.managedBase({
        workspaceId: repoConfig.workspaceId,
        worktreeBasePath: checkout.worktreeBasePath,
      });
      const workspaceRoots = [checkout.repoPath, worktreeBase];
      const { html: rawHtml, baseDir } =
        source.kind === "path" ? yield* filePort.readHtmlFile(source.path, workspaceRoots) : source;
      if (source.kind === "html" && baseDir !== undefined) {
        yield* filePort.validateImageBaseDir(baseDir, workspaceRoots);
      }

      const viewportHeight = findHtmlPreviewViewportHeight(rawHtml);
      if (viewportHeight !== undefined) {
        return yield* new HostValidationError({
          field: "html",
          message: `html must not use the viewport height unit or class '${viewportHeight}'. The preview frame grows to fit the page, so a viewport height would make it grow again and again. Let content set the height, or use fixed pixel heights.`,
        });
      }

      const inlinedHtml = yield* inlineLocalHtmlPreviewImages(
        rawHtml,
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

      const previewId = createPreviewId();
      const saved = yield* store.save({
        workspaceId: repoConfig.workspaceId,
        previewId,
        html: inlinedHtml,
        byteSize,
      });

      return {
        htmlPreview: {
          previewId: saved.previewId,
          title,
          byteSize: saved.byteSize,
        },
      };
    }),

  read: ({ workspaceId, previewId }) => store.read({ workspaceId, previewId }),
});
