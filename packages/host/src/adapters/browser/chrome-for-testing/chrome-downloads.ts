import { cdpCommand, type CdpConnection } from "../cdp/cdp-target-session";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { Effect } from "effect";
import { z } from "zod";
import type { BrowserDownload } from "@openducktor/contracts";
import {
  BrowserEngineError,
  type BrowserEngineEvent,
  type CdpEvent,
} from "../../../ports/browser-engine-port";
import { errorMessage } from "../../../effect/host-errors";

const start = z.object({
  guid: z.uuid(),
  frameId: z.string(),
  suggestedFilename: z.string(),
  url: z.string(),
});
const progress = z.object({
  guid: z.uuid(),
  receivedBytes: z.number(),
  totalBytes: z.number(),
  state: z.enum(["inProgress", "completed", "canceled"]),
});
const failed = (cause: unknown) =>
  new BrowserEngineError({
    operation: "browser.download",
    code: "operation_failed",
    message: "Cannot store the browser download. " + errorMessage(cause),
  });

const remove = (path: string) =>
  Effect.tryPromise({ try: () => rm(path, { recursive: true, force: true }), catch: failed });

/** Completed files belong to the tab, even when its Chrome process exits. */
export function createTabDownloads() {
  const files = new Map<string, Set<Promise<string | null>>>();
  function save(
    tabId: string,
    source: string,
    name: string,
    report: (change: Partial<BrowserDownload>) => void,
  ) {
    const paths = files.get(tabId) ?? new Set();
    files.set(tabId, paths);
    const saving = async () => {
      let rootPath: string | null = null;
      try {
        rootPath = await mkdtemp(join(tmpdir(), "odt-tab-download-"));
        await rename(source, join(rootPath, name));
        report({ state: "completed", file: { rootPath, relativePath: name } });
      } catch (cause) {
        report({ state: "failed", error: failed(cause).message });
      }
      return rootPath;
    };
    const result = saving();
    paths.add(result);
    return result;
  }
  const close = (tabId: string) =>
    Effect.gen(function* () {
      const paths = files.get(tabId);
      if (!paths) return;
      for (const saving of paths) {
        const path = yield* Effect.promise(() => saving);
        if (path) yield* remove(path);
      }
      files.delete(tabId);
    });
  return {
    save,
    close,
    dispose: () => Effect.forEach([...files.keys()], close, { discard: true }),
  };
}

export function chromeDownloads(
  files: ReturnType<typeof createTabDownloads>,
  emit: (event: BrowserEngineEvent) => void,
  connection: CdpConnection,
  owner: (frame: string) => string | null,
) {
  return Effect.gen(function* () {
    const root = yield* Effect.tryPromise({
      try: () => mkdtemp(join(tmpdir(), "odt-download-")),
      catch: failed,
    });
    const items = new Map<
      string,
      { tabId: string; download: BrowserDownload; active: boolean; saving?: Promise<string | null> }
    >();
    function handle({ method, params }: CdpEvent) {
      if (method === "Browser.downloadWillBegin") {
        const info = start.parse(params);
        const tabId = owner(info.frameId);
        if (!tabId) return;
        const name = basename(info.suggestedFilename);
        const download: BrowserDownload = {
          downloadId: info.guid,
          url: info.url,
          fileName: !name || /^\.+$/.test(name) ? "download" : name,
          state: "in_progress",
          receivedBytes: 0,
          totalBytes: null,
          error: null,
        };
        items.set(info.guid, { tabId, download, active: true });
        emit({ type: "download_updated", tabId, download });
      }
      if (method !== "Browser.downloadProgress") return;
      const info = progress.parse(params);
      const item = items.get(info.guid);
      if (!item?.active) return;
      const { tabId, download } = item;
      const update = (patch: Partial<BrowserDownload>) => {
        if (items.get(info.guid) === item)
          emit({
            type: "download_updated",
            tabId,
            download: {
              ...download,
              receivedBytes: info.receivedBytes,
              totalBytes: info.totalBytes || null,
              ...patch,
            },
          });
      };
      if (info.state === "inProgress") return update({});
      item.active = false;
      if (info.state === "canceled")
        return update({ state: "canceled", error: "Download stopped before completion." });
      item.saving = files.save(tabId, join(root, info.guid), download.fileName, update);
    }
    return {
      setup: cdpCommand(connection, "", "Browser.setDownloadBehavior", {
        behavior: "allowAndName",
        eventsEnabled: true,
        downloadPath: root,
      }),
      handle,
      close: (tabId: string) =>
        Effect.gen(function* () {
          for (const [id, item] of items) {
            if (item.tabId !== tabId) continue;
            if (item.active)
              yield* cdpCommand(connection, "", "Browser.cancelDownload", { guid: id }).pipe(
                Effect.mapError(failed),
              );
            if (item.saving) yield* Effect.promise(() => item.saving!);
            items.delete(id);
            yield* remove(join(root, id + ".crdownload"));
            yield* remove(join(root, id));
          }
          yield* files.close(tabId);
        }),
      dispose: Effect.gen(function* () {
        for (const item of items.values()) {
          if (item.saving) yield* Effect.promise(() => item.saving!);
        }
        yield* remove(root);
      }),
    };
  });
}
