import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { createTestWebView, serveFixturePage } from "../browser-fixture-page.test-support";
import { withViteTestServer } from "../vite-test-server";

type Rect = { top: number; bottom: number; left: number; right: number; width: number };
type ScrollSnapshot = {
  dialog: Rect;
  header: Rect;
  body: Rect;
  footer: Rect;
  close: Rect;
  firstItem: Rect;
  dialogScrollTop: number;
  bodyScrollTop: number;
  bodyHorizontalOverflow: boolean;
  aboveHeaderHitInBody: boolean;
  belowFooterHitInBody: boolean;
  closeButtonHit: boolean;
};

let view: Bun.WebView;
let app: Bun.Server<unknown>;

async function compileFrontendStyles(): Promise<string> {
  const stylesPath = path.resolve(import.meta.dir, "../../../frontend/src/styles.css");
  let css = "";
  await withViteTestServer(
    {
      logLevel: "silent",
      plugins: [tailwindcss()],
      server: { host: "127.0.0.1", port: 0, ws: false, preTransformRequests: false },
    },
    async (server) => {
      const result = await server.transformRequest(`/@fs/${stylesPath.replace(/\\/g, "/")}?direct`);
      if (!result?.code) throw new Error("Could not compile frontend styles for dialog test.");
      css = result.code;
    },
  );
  return css;
}

// Compile the real frontend CSS and start one browser for the dialog scroll cases.
beforeAll(async () => {
  const css = await compileFrontendStyles();
  app = await serveFixturePage(
    new URL("../../../frontend/src/components/ui/dialog-scroll.fixture.tsx", import.meta.url),
    `<style>${css}</style>`,
  );
  view = createTestWebView();
  await view.navigate("about:blank");
  await view.resize(1280, 480);
}, 30_000);

afterAll(() => {
  view.close();
  app.stop(true);
});

async function measureDialogScroll(
  variant: "default-form" | "default-direct" | "bare-default" | "p0-form",
  theme: "light" | "dark",
): Promise<{ before: ScrollSnapshot; scrolled: ScrollSnapshot }> {
  const url = new URL(app.url);
  url.searchParams.set("variant", variant);
  url.searchParams.set("theme", theme);
  await view.navigate(url.href);
  return view.evaluate(`(async () => {
    for (let attempt = 0; attempt < 60 && !document.querySelector('[data-slot="dialog-content"]'); attempt += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    if (!dialog) throw new Error("Dialog content did not mount.");
    const header = document.querySelector('[data-slot="dialog-header"]');
    const body = document.querySelector('[data-slot="dialog-body"]');
    const footer = document.querySelector('[data-slot="dialog-footer"]');
    const close = dialog.querySelector(':scope > button');
    const firstItem = body.querySelector('[data-body-item="0"]');
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
    };
    const snapshot = () => {
      const d = rect(dialog);
      const h = rect(header);
      const b = rect(body);
      const f = rect(footer);
      const c = rect(close);
      const midX = Math.round((d.left + d.right) / 2);
      const aboveHeaderEl = h.top - d.top > 4
        ? document.elementFromPoint(midX, Math.round((d.top + h.top) / 2))
        : null;
      const belowFooterEl = d.bottom - f.bottom > 4
        ? document.elementFromPoint(midX, Math.round((f.bottom + d.bottom) / 2))
        : null;
      const closeHitEl = document.elementFromPoint(
        Math.round((c.left + c.right) / 2),
        Math.round((c.top + c.bottom) / 2),
      );
      return {
        dialog: d,
        header: h,
        body: b,
        footer: f,
        close: c,
        firstItem: rect(firstItem),
        dialogScrollTop: dialog.scrollTop,
        bodyScrollTop: body.scrollTop,
        bodyHorizontalOverflow: body.scrollWidth > body.clientWidth + 1,
        aboveHeaderHitInBody: Boolean(aboveHeaderEl && body.contains(aboveHeaderEl)),
        belowFooterHitInBody: Boolean(belowFooterEl && body.contains(belowFooterEl)),
        closeButtonHit: Boolean(closeHitEl && close.contains(closeHitEl)),
      };
    };
    const before = snapshot();
    const scroller = body.scrollHeight > body.clientHeight ? body : dialog;
    scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) / 2);
    const scrolled = snapshot();
    return { before, scrolled };
  })()`);
}

test.each([
  { variant: "default-form" as const, theme: "light" as const, padded: true, bleed: true },
  { variant: "default-form" as const, theme: "dark" as const, padded: true, bleed: true },
  { variant: "default-direct" as const, theme: "light" as const, padded: true, bleed: true },
  { variant: "bare-default" as const, theme: "light" as const, padded: true, bleed: false },
  { variant: "p0-form" as const, theme: "light" as const, padded: false, bleed: false },
])(
  "$variant ($theme) clips scrolling content between header and footer and keeps close in view",
  async ({ variant, theme, padded, bleed }) => {
    const { before, scrolled } = await measureDialogScroll(variant, theme);

    // Scrolling must actually move content without creating horizontal overflow.
    expect(scrolled.dialogScrollTop + scrolled.bodyScrollTop).toBeGreaterThan(0);
    expect(scrolled.bodyHorizontalOverflow).toBe(false);

    // No content shows above the header or below the footer while the dialog scrolls.
    expect(scrolled.aboveHeaderHitInBody).toBe(false);
    expect(scrolled.belowFooterHitInBody).toBe(false);

    // The header, footer, and close button stay fixed and clickable while scrolling.
    expect(scrolled.header.top).toBe(before.header.top);
    expect(scrolled.header.bottom).toBe(before.header.bottom);
    expect(scrolled.footer.top).toBe(before.footer.top);
    expect(scrolled.footer.bottom).toBe(before.footer.bottom);
    expect(scrolled.close.top).toBe(before.close.top);
    expect(scrolled.close.right).toBe(before.close.right);
    expect(scrolled.closeButtonHit).toBe(true);

    // Body viewport stays strictly between header and footer.
    expect(scrolled.body.top).toBeGreaterThanOrEqual(scrolled.header.bottom);
    expect(scrolled.body.bottom).toBeLessThanOrEqual(scrolled.footer.top);

    if (padded) {
      // Preserve the 24 px outer padding (plus 1 px border) of default DialogContent.
      expect(Math.round(before.header.top - before.dialog.top)).toBe(25);
      expect(Math.round(before.dialog.bottom - before.footer.bottom)).toBe(25);
    }
    if (bleed) {
      // Bleed body scrollport to the dialog border while keeping content aligned with header and footer.
      expect(Math.round(before.body.left - before.dialog.left)).toBe(1);
      expect(Math.round(before.firstItem.left)).toBe(Math.round(before.header.left));
      expect(Math.round(before.firstItem.right)).toBe(Math.round(before.footer.right));
    }
  },
  20_000,
);
