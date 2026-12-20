/**
 * A real browser for a test: system WebKit on macOS, and an installed Chrome, Chromium, Edge, or
 * Brave elsewhere. The first start on a fresh GitHub Linux runner took 1 to 14 seconds, and a
 * second start on the same runner took under 1 second, so start it in `beforeAll`.
 */
export const createTestWebView = (): Bun.WebView =>
  new Bun.WebView({
    backend: process.platform === "darwin" ? "webkit" : { type: "chrome", url: false },
    console: globalThis.console,
  });

/**
 * Bundles a React fixture of the frontend and serves it at `/` in a page with a `#fixture` mount.
 * `head` adds markup before the fixture script, such as styles or helpers of the test.
 */
export async function serveFixturePage(fixture: URL, head = ""): Promise<Bun.Server<unknown>> {
  const { outputs } = await Bun.build({
    entrypoints: [Bun.fileURLToPath(fixture)],
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const [script] = outputs;
  if (!script) throw new Error("The browser test bundle has no entry point.");
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(
        `<!doctype html><title>Browser test</title>${head}<main id="fixture"></main><script type="module" src="/fixture.js"></script>`,
        { headers: { "content-type": "text/html" } },
      ),
      "/fixture.js": new Response(script, { headers: { "content-type": "text/javascript" } }),
      "/favicon.ico": new Response(null, { status: 204 }),
    },
  });
}
