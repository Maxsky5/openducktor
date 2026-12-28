import { afterEach, describe, expect, test } from "bun:test";
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ODT_HTML_PREVIEW_MAX_STORED_BYTES } from "@openducktor/contracts";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { createNodeHtmlPreviewFilePort } from "../../adapters/node/filesystem-html-preview-file-port";
import { createNodeSessionHtmlPreviewStore } from "../../adapters/node/filesystem-session-html-preview-store";
import type { HtmlPreviewFilePort } from "../../ports/html-preview-file-port";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { inlineLocalHtmlPreviewImages } from "./html-preview-image-inliner";
import { createSessionHtmlPreviewPublisher } from "./session-html-preview-publisher";
import { createSessionHtmlPreviewService } from "./session-html-preview-service";
import { createTestWorktreeBases } from "../../test-support/worktree-bases";

const ONE_PIXEL_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex",
);

const cleanups = new Set<() => Promise<void>>();
afterEach(async () => {
  await Promise.all(Array.from(cleanups, (cleanup) => cleanup()));
  cleanups.clear();
});

const createHarness = async (owner: RuntimeSessionOwner) => {
  const dir = await mkdtemp(path.join(tmpdir(), "odt-html-preview-service-"));
  cleanups.add(() => rm(dir, { recursive: true, force: true }));
  const configDir = path.join(dir, "config");
  const repoDir = path.join(dir, "repo");
  const worktreeBase = path.join(configDir, "worktrees", "ws-1");
  const tempRoot = path.join(dir, "temp");
  const outsideDir = path.join(dir, "outside");
  await Promise.all([
    mkdir(configDir, { recursive: true }),
    mkdir(repoDir, { recursive: true }),
    mkdir(worktreeBase, { recursive: true }),
    mkdir(tempRoot, { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ]);

  const store = createNodeSessionHtmlPreviewStore({ configDir });
  let nextId = 0;
  const previews = createSessionHtmlPreviewService({
    store,
    filePort: createNodeHtmlPreviewFilePort({ blockedRoots: [configDir] }),
    workspaceSettingsService: {
      getLocalRepoConfig: (workspace) =>
        Effect.succeed(
          repoConfigFixture({
            workspaceId: workspace instanceof Object ? workspace.workspaceId : workspace,
            workspaceName: "Workspace",
            checkouts: [{ runnerId: TEST_RUNNER_ID, checkout: { repoPath: repoDir } }],
          }),
        ),
    },
    worktreeBases: createTestWorktreeBases({
      resolveConfiguredPath: (value) => value,
      defaultWorktreeBasePath: () => worktreeBase,
    }),
    createPreviewId: () => `11111111-1111-4111-8111-${String(++nextId).padStart(12, "0")}`,
  });
  // The MCP tool checks the caller on the server before the runner publishes.
  const service = {
    ...previews,
    ...createSessionHtmlPreviewPublisher({ resolve: () => Effect.succeed(owner) }, previews),
  };

  return { dir, service, store, configDir, repoDir, worktreeBase, tempRoot, outsideDir };
};

describe("createSessionHtmlPreviewService", () => {
  test("stores inline HTML in the dedicated preview folder, reads it back, and removes it with the workspace", async () => {
    const { service, store, configDir } = await createHarness({
      kind: "task",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "sess-1",
      taskId: "task-1",
      role: "build",
    });

    const html = "<!doctype html><main><h1>Ready</h1></main>";
    const published = await Effect.runPromise(
      service.publish({
        workspaceId: "ws-1",
        caller: { runtime: "opencode", runtimeSessionId: "sess-1" },
        title: "Release summary",
        source: { kind: "html", html },
      }),
    );

    const previewId = "11111111-1111-4111-8111-000000000001";
    const expectedSize = Buffer.byteLength(html, "utf8");
    expect(published).toEqual({
      htmlPreview: {
        previewId,
        title: "Release summary",
        byteSize: expectedSize,
      },
    });

    const storedPath = path.join(configDir, "session-html-previews", "ws-1", `${previewId}.html`);
    expect(await readFile(storedPath, "utf8")).toBe(html);

    const loaded = await Effect.runPromise(
      service.read({ runnerId: TEST_RUNNER_ID, workspaceId: "ws-1", previewId }),
    );
    expect(loaded).toEqual({ previewId, html, byteSize: expectedSize });

    await Effect.runPromise(store.removeWorkspace("ws-1"));
    const afterRemove = await Effect.runPromise(
      Effect.flip(service.read({ runnerId: TEST_RUNNER_ID, workspaceId: "ws-1", previewId })),
    );
    expect(afterRemove._tag).toBe("HostResourceError");
  });

  test("publishes an HTML file from the workspace or worktree and inlines local PNG and SVG images while leaving script literals, quoted decoys, and link URLs intact", async () => {
    const { service, repoDir, worktreeBase, tempRoot } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const pngPath = path.join(repoDir, "chart.png");
    const ampPngPath = path.join(repoDir, "a&b.png");
    const svgPath = path.join(tempRoot, "icon.svg");
    const htmlPath = path.join(worktreeBase, "report.html");
    await writeFile(pngPath, ONE_PIXEL_PNG);
    await writeFile(ampPngPath, ONE_PIXEL_PNG);
    await writeFile(
      svgPath,
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
    );
    const escapedAmpUrl = pathToFileURL(ampPngPath).href.replaceAll("&", "&amp;");
    await writeFile(
      htmlPath,
      `<!doctype html><html><head><link rel="icon" href="/favicon.ico" /><style>/* Style <textarea> embeds. <!-- */ .hero{background:url("${pngPath}")}</style></head><body><div title='img src="file:///missing-decoy.png"' data-snippet='src="${pngPath}"'></div><img alt="x"src="${pngPath}" /><img src="${escapedAmpUrl}" /><img src="${pathToFileURL(svgPath).href}" /><script>const untouched = "${pngPath}";</script></body></html>`,
    );

    const published = await Effect.runPromise(
      service.publish({
        workspaceId: "ws-1",
        caller: { runtime: "opencode", runtimeSessionId: "chat-1" },
        title: "File report",
        source: { kind: "path", path: htmlPath },
      }),
    );
    const loaded = await Effect.runPromise(
      service.read({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "ws-1",
        previewId: published.htmlPreview.previewId,
      }),
    );

    const pngDataUri = `data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}`;
    // Tag names and `<!--` in CSS text must not hide the images after the stylesheet.
    expect(loaded.html).toContain(`background:url("${pngDataUri}")`);
    expect(loaded.html).toContain(`alt="x"src="${pngDataUri}"`);
    expect(loaded.html).not.toContain("&amp;b.png");
    expect(loaded.html).toContain('src="data:image/svg+xml;base64,');
    expect(loaded.html).toContain('href="/favicon.ico"');
    // Decoy text inside unrelated quoted attributes and script string literals must stay untouched.
    expect(loaded.html).toContain(`title='img src="file:///missing-decoy.png"'`);
    expect(loaded.html).toContain(`data-snippet='src="${pngPath}"'`);
    expect(loaded.html).toContain(`const untouched = "${pngPath}";`);
  });

  test.each(["file document", "file fragment", "inline fragment"] as const)(
    "embeds relative images from %s input",
    async (input) => {
      const { service, tempRoot } = await createHarness({
        kind: "workspace",
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        externalSessionId: "chat-1",
        sessionId: "chat-1",
        archived: false,
        roleSnapshotId: null,
      });
      const fragment =
        '<!-- <base href="https://example.com/"> --><style>.picture{background:url(before.png)}</style><img class="picture" src="before.png" srcset="data:image/svg+xml,%3Csvg%3Edecoy.png 1x, ./after%20sample.png 2x"><img src="./after%20sample.png">';
      const html = input === "file document" ? `<!doctype html>${fragment}` : fragment;
      const htmlPath = path.join(tempRoot, "compare.html");
      await writeFile(htmlPath, html);
      await writeFile(path.join(tempRoot, "before.png"), ONE_PIXEL_PNG);
      await writeFile(path.join(tempRoot, "after sample.png"), ONE_PIXEL_PNG);

      const { htmlPreview } = await Effect.runPromise(
        service.publish({
          workspaceId: "ws-1",
          caller: { runtime: "opencode", runtimeSessionId: "chat-1" },
          title: "Comparison",
          source:
            input === "inline fragment"
              ? { kind: "html", html, baseDir: tempRoot }
              : { kind: "path", path: htmlPath },
        }),
      );
      const loaded = await Effect.runPromise(
        service.read({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          previewId: htmlPreview.previewId,
        }),
      );
      const png = `data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}`;
      expect(loaded.html).toContain(`background:url(${png})`);
      expect(loaded.html).toContain(`srcset="data:image/svg+xml,%3Csvg%3Edecoy.png 1x, ${png} 2x"`);
      expect(loaded.html.split(`src="${png}"`)).toHaveLength(3);
    },
  );

  // Agents keep work files where their instructions say, such as `~/Downloads/<lab>/`. The
  // harness `outsideDir` stands for such a folder: it is outside the repository, the worktree
  // base, and the temporary directory, and outside the blocked config directory.
  test.each(["file path", "inline html with baseDir", "inline html with absolute image"] as const)(
    "publishes a page with its local image from a folder outside the workspace roots (%s)",
    async (input) => {
      const { service, outsideDir } = await createHarness({
        kind: "task",
        runtimeKind: "claude",
        runtimeProfileId: "claude",
        externalSessionId: "sess-1",
        taskId: "task-1",
        role: "build",
      });
      const imagePath = path.join(outsideDir, "rail-dark.png");
      await writeFile(imagePath, ONE_PIXEL_PNG);
      const htmlPath = path.join(outsideDir, "preview.html");
      await writeFile(htmlPath, '<!doctype html><img src="rail-dark.png">');
      const source =
        input === "file path"
          ? { kind: "path" as const, path: htmlPath }
          : input === "inline html with baseDir"
            ? { kind: "html" as const, html: '<img src="rail-dark.png">', baseDir: outsideDir }
            : { kind: "html" as const, html: `<img src="${imagePath}">` };

      const { htmlPreview } = await Effect.runPromise(
        service.publish({
          workspaceId: "ws-1",
          caller: { runtime: "claude", runtimeSessionId: "sess-1" },
          title: "Workflow rail by theme",
          source,
        }),
      );
      const loaded = await Effect.runPromise(
        service.read({
          runnerId: TEST_RUNNER_ID,
          workspaceId: "ws-1",
          previewId: htmlPreview.previewId,
        }),
      );

      expect(loaded.html).toContain(
        `src="data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}"`,
      );
    },
  );

  test("reports relative image paths without a base directory and missing base directories", async () => {
    const { service, tempRoot } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const publish = (html: string, baseDir?: string) =>
      Effect.runPromise(
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller: { runtime: "opencode", runtimeSessionId: "chat-1" },
            title: "Comparison",
            source: { kind: "html", html, baseDir },
          }),
        ),
      );
    const withoutBase = await publish('<img src="before.png">');
    expect(withoutBase.message).toContain("before.png");
    expect(withoutBase.message).toContain("baseDir");
    const missingBase = await publish('<img src="before.png">', path.join(tempRoot, "missing"));
    expect(missingBase).toMatchObject({ _tag: "HostValidationError", field: "baseDir" });
  });

  test("keeps static image URLs that resolve against an HTTPS base", async () => {
    const { service, repoDir } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    // A browser resolves a root-relative path against the HTTPS base, even when the path exists here.
    const pngPath = path.join(repoDir, "chart.png");
    await writeFile(pngPath, ONE_PIXEL_PNG);
    // On Windows, a drive path is an explicit local path; the URL path keeps a leading slash.
    const rootRelativePath = pathToFileURL(pngPath).pathname;
    const html = `<!doctype html><html><head><base href="https://example.com/"></head><body><img src="chart.png"><img src="${rootRelativePath}"></body></html>`;
    const { htmlPreview } = await Effect.runPromise(
      service.publish({
        workspaceId: "ws-1",
        caller: { runtime: "opencode", runtimeSessionId: "chat-1" },
        title: "Remote chart",
        source: { kind: "html", html },
      }),
    );
    const loaded = await Effect.runPromise(
      service.read({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "ws-1",
        previewId: htmlPreview.previewId,
      }),
    );
    expect(loaded.html).toBe(html);
  });

  test("stores viewport heights as fixed pixel heights", async () => {
    const { service } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const { htmlPreview } = await Effect.runPromise(
      service.publish({
        workspaceId: "ws-1",
        caller: { runtime: "opencode", runtimeSessionId: "chat-1" },
        title: "Tall page",
        source: {
          kind: "html",
          html: '<main class="min-h-screen" style="height: 50dvh">tall</main>',
        },
      }),
    );
    const loaded = await Effect.runPromise(
      service.read({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "ws-1",
        previewId: htmlPreview.previewId,
      }),
    );
    const expected = '<main class="min-h-[800px]" style="height: 400px">tall</main>';
    expect(loaded.html).toBe(expected);
    expect(htmlPreview.byteSize).toBe(Buffer.byteLength(expected));
  });

  test("rejects spoofed images, root-relative images, blocked configDir paths, symlinks, hardlinks, and non-HTML files", async () => {
    const { service, configDir, repoDir } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const caller = { runtime: "opencode" as const, runtimeSessionId: "chat-1" };

    const fakePng = path.join(repoDir, "fake.png");
    await writeFile(fakePng, "not a png file");

    const realPng = path.join(repoDir, "real.png");
    await writeFile(realPng, ONE_PIXEL_PNG);
    const hardlinkPng = path.join(repoDir, "hard.png");
    await link(realPng, hardlinkPng);

    const blockedHtml = path.join(configDir, "secret.html");
    await writeFile(blockedHtml, "<!doctype html><p>secret</p>");
    const missingRoot = `/odt-missing-${crypto.randomUUID()}`;
    const blockedPng = path.join(configDir, "secret.png");
    await writeFile(blockedPng, ONE_PIXEL_PNG);

    const realHtml = path.join(repoDir, "real.html");
    await writeFile(realHtml, "<!doctype html><p>ok</p>");
    const symlinkHtml = path.join(repoDir, "link.html");
    await symlink(realHtml, symlinkHtml);
    const hardlinkHtml = path.join(repoDir, "hard.html");
    await link(realHtml, hardlinkHtml);

    const notHtml = path.join(repoDir, "notes.html");
    await writeFile(notHtml, "plain text without html header");

    const errors = await Effect.runPromise(
      Effect.all([
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Spoofed",
            source: { kind: "html", html: `<img src="${fakePng}" />` },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Blocked",
            source: { kind: "path", path: blockedHtml },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Blocked file:// image",
            source: { kind: "html", html: `<img src="${pathToFileURL(blockedPng).href}" />` },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Hardlinked image",
            source: { kind: "html", html: `<img src="${hardlinkPng}" />` },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Symlink",
            source: { kind: "path", path: symlinkHtml },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Hardlink",
            source: { kind: "path", path: hardlinkHtml },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            title: "Plain text",
            source: { kind: "path", path: notHtml },
          }),
        ),
        Effect.flip(
          service.publish({
            workspaceId: "ws-1",
            caller,
            // The preview frame has an opaque origin, so a root-relative URL can never load.
            title: "Root-relative image",
            source: {
              kind: "html",
              html: `<img src="${missingRoot}/logo.png"><img src="${missingRoot}/logo.png?v=1"><img src="${missingRoot}/logo">`,
            },
          }),
        ),
      ]),
    );

    expect(errors.map((error) => error._tag)).toEqual([
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
      "HostValidationError",
    ]);
    expect(errors[0]?.message).toContain("image format");
    expect(errors[1]?.message).toContain("config directory");
    expect(errors[2]?.message).toContain("Could not inline local image");
    expect(errors[3]?.message).toContain("Could not inline local image");
    expect(errors[4]?.message).toContain("symlink");
    expect(errors[5]?.message).toContain("hard-linked");
    expect(errors[6]?.message).toContain("HTML document");
    expect(errors[7]?.message).toContain("full HTTPS URL");
    expect(errors[7]?.message).toContain(`${missingRoot}/logo.png?v=1`);
    expect(errors[7]?.message).toContain(`${missingRoot}/logo. Make sure`);
  });

  test("blocks files reached through a symlink into the config directory and reports missing images", async () => {
    const { dir, configDir, tempRoot } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const configAlias = path.join(dir, "config-alias");
    await symlink(configDir, configAlias);
    await writeFile(path.join(configDir, "secret.html"), "<!doctype html><p>secret</p>");
    const filePort = createNodeHtmlPreviewFilePort({ blockedRoots: [configDir] });

    const blockedHtml = await Effect.runPromise(
      Effect.flip(filePort.readHtmlFile(path.join(configAlias, "secret.html"), [])),
    );
    expect(blockedHtml.message).toContain("config directory");
    expect(
      await Effect.runPromise(
        filePort.readLocalImage(path.join(configAlias, "missing.png"), [], 1024),
      ),
    ).toEqual({ kind: "blocked" });

    const missingPng = path.join(tempRoot, "missing.png");
    const missingImageErr = await Effect.runPromise(
      Effect.flip(inlineLocalHtmlPreviewImages(`<img src="${missingPng}" />`, [], filePort)),
    );
    expect(missingImageErr.message).toContain("Could not inline local image");
    expect(missingImageErr.message).toContain(missingPng);
  });

  test("rewrites local image URLs according to HTML, CSS, and file URL syntax", async () => {
    const { tempRoot } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const port = createNodeHtmlPreviewFilePort({ blockedRoots: [] });
    await writeFile(path.join(tempRoot, "chart.png"), ONE_PIXEL_PNG);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><view id="detail" viewBox="0 0 5 5"/></svg>';
    const svgPath = path.join(tempRoot, "icon.svg");
    await writeFile(svgPath, svg);
    const hashInFilename = path.join(tempRoot, "icon.svg#literal.svg");
    await writeFile(hashInFilename, svg);
    const png = `data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}`;
    const svgUri = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
    const inline = (html: string) =>
      Effect.runPromise(inlineLocalHtmlPreviewImages(html, [tempRoot], port, tempRoot));
    const cssText = '.example::after{content:"url(missing.png) url(chart.png)"}';
    expect(await inline(`<style>${cssText}.pic{background:url(chart.png)}</style>`)).toBe(
      `<style>${cssText}.pic{background:url(${png})}</style>`,
    );
    expect(await inline('<img style="background:url(&quot;chart.png&quot;)">')).toBe(
      `<img style="background:url(&quot;${png}&quot;)">`,
    );
    expect(await inline('<img srcset="chart.png&#44; ./chart.png">')).toBe(
      `<img srcset="${png}&#44; ${png}">`,
    );
    const https = '<img src="https&colon;//example.com/chart.png">';
    expect(await inline(https)).toBe(https);
    expect(
      await inline(
        '<img src="chart%2Epng" srcset="chart%2Epng" style="background:url(chart%2Epng)">',
      ),
    ).toBe(`<img src="${png}" srcset="${png}" style="background:url(${png})">`);
    expect(await inline('<img src="icon.svg#detail">')).toBe(`<img src="${svgUri}#detail">`);
    expect(await inline(`<img src="${svgPath}#detail">`)).toBe(`<img src="${svgUri}#detail">`);
    expect(await inline(`<img src="${hashInFilename}">`)).toBe(`<img src="${svgUri}">`);
  });

  test("charges the bytes of the original image reference at the stored size limit", async () => {
    const { tempRoot } = await createHarness({
      kind: "workspace",
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      externalSessionId: "chat-1",
      sessionId: "chat-1",
      archived: false,
      roleSnapshotId: null,
    });
    const port: HtmlPreviewFilePort = {
      ...createNodeHtmlPreviewFilePort({ blockedRoots: [] }),
      readLocalImage: () =>
        Effect.succeed({ kind: "ok", bytes: ONE_PIXEL_PNG, size: ONE_PIXEL_PNG.byteLength }),
    };
    const encoded = `<img src="data:image/png;base64,${ONE_PIXEL_PNG.toString("base64")}">`;
    const padding = " ".repeat(ODT_HTML_PREVIEW_MAX_STORED_BYTES - Buffer.byteLength(encoded));
    const inline = (html: string) => inlineLocalHtmlPreviewImages(html, [tempRoot], port, tempRoot);
    for (const source of ["chart.png", " chart.png "]) {
      const result = await Effect.runPromise(inline(`<img src="${source}">${padding}`));
      expect(Buffer.byteLength(result)).toBe(ODT_HTML_PREVIEW_MAX_STORED_BYTES);
      expect(result.startsWith(encoded)).toBe(true);
    }
    const comparison = `<img src="chart.png"><img src="${" ".repeat(1024)}comparison.png">`;
    const comparisonPadding = " ".repeat(
      ODT_HTML_PREVIEW_MAX_STORED_BYTES - comparison.length - 50,
    );
    const fitted = await Effect.runPromise(inline(comparison + comparisonPadding));
    expect(Buffer.byteLength(fitted)).toBe(2 * encoded.length + comparisonPadding.length);
    expect(fitted.startsWith(encoded + encoded)).toBe(true);
  });

  test("short-circuits before reading remaining images once the 25 MiB stored size budget is exceeded", async () => {
    const readPaths: string[] = [];
    const chunkSize = 8 * 1024 * 1024;
    const pngChunk = Buffer.alloc(chunkSize);
    ONE_PIXEL_PNG.copy(pngChunk, 0);

    const stubPort: HtmlPreviewFilePort = {
      ...createNodeHtmlPreviewFilePort({ blockedRoots: [] }),
      readLocalImage: (filePath) => {
        readPaths.push(filePath);
        return Effect.succeed({ kind: "ok", bytes: pngChunk, size: chunkSize });
      },
    };

    const images = Array.from({ length: 12 }, (_, idx) => `<img src="/repo/img-${idx}.png" />`);
    const error = await Effect.runPromise(
      Effect.flip(inlineLocalHtmlPreviewImages(images.join(""), ["/repo"], stubPort)),
    );
    expect(error._tag).toBe("HostValidationError");
    expect(error.message).toContain(
      `${(ODT_HTML_PREVIEW_MAX_STORED_BYTES / (1024 * 1024)).toFixed(1)} MiB`,
    );
    expect(readPaths.length).toBeLessThan(images.length);
  });
});
