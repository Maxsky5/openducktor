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

// Compile the real frontend CSS and start one browser for the dialog layout cases.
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

async function openFixture(
  variant:
    | "default-form"
    | "default-direct"
    | "bare-default"
    | "p0-form"
    | "folder-picker"
    | "terminal-close"
    | "git-conflict"
    | "discard-changes",
  options?: {
    theme?: "light" | "dark";
    tall?: boolean;
    width?: number;
    height?: number;
    targetBranch?: string | undefined;
  },
): Promise<void> {
  await view.resize(options?.width ?? 1280, options?.height ?? 480);
  const url = new URL(app.url);
  url.searchParams.set("variant", variant);
  url.searchParams.set("theme", options?.theme ?? "light");
  if (options?.tall === false) url.searchParams.set("tall", "0");
  if (options?.targetBranch) url.searchParams.set("targetBranch", options.targetBranch);
  await view.navigate(url.href);
  await view.evaluate(`(async () => {
    for (let attempt = 0; attempt < 60 && !document.querySelector('[data-slot="dialog-content"]'); attempt += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    if (!dialog) throw new Error("Dialog content did not mount.");
    // Finish the open scale animation so production dialogs are measured at their settled size.
    for (const animation of dialog.getAnimations()) animation.finish();
    // Wait two frames so ResizeObserver syncs any scrollbar gutter before measurements.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`);
}

async function measureDialogScroll(
  variant: "default-form" | "default-direct" | "bare-default" | "p0-form",
  theme: "light" | "dark",
): Promise<{ before: ScrollSnapshot; scrolled: ScrollSnapshot }> {
  await openFixture(variant, { theme });
  return view.evaluate(`(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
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

test("padded bodies keep the same right inset with and without vertical overflow", async () => {
  await openFixture("default-form", { theme: "light", tall: false });
  const result = await view.evaluate<{
    errors: string[];
    fitting: {
      insetRight: number;
      insetLeft: number;
      itemRight: number;
      footerRight: number;
      bodyOverflow: boolean;
    };
    overflowing: {
      insetRight: number;
      insetLeft: number;
      itemRight: number;
      footerRight: number;
      bodyOverflow: boolean;
    };
    collapsed: {
      insetRight: number;
      insetLeft: number;
      itemRight: number;
      footerRight: number;
      bodyOverflow: boolean;
    };
  }>(`(async () => {
    const errors = [];
    const onError = (event) => errors.push(String(event.message || event.error || "unknown"));
    window.addEventListener("error", onError);
    const measure = () => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const body = document.querySelector('[data-slot="dialog-body"]');
      const footer = document.querySelector('[data-slot="dialog-footer"]');
      const item = body.querySelector('[data-body-item="0"]');
      const d = dialog.getBoundingClientRect();
      const f = footer.getBoundingClientRect();
      const i = item.getBoundingClientRect();
      return {
        insetLeft: Math.round(i.left - d.left),
        insetRight: Math.round(d.right - i.right),
        itemRight: Math.round(i.right),
        footerRight: Math.round(f.right),
        bodyOverflow: body.scrollHeight > body.clientHeight + 1,
      };
    };
    // Wait three frames: frame 1 layout/ResizeObserver queues the gutter sync rAF, frame 2 runs
    // it, and frame 3 reflects the updated padding-right.
    const settle = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    try {
      const fitting = measure();
      window.setTallContent?.(true);
      await settle();
      const overflowing = measure();
      window.setTallContent?.(false);
      await settle();
      const collapsed = measure();
      return { errors, fitting, overflowing, collapsed };
    } finally {
      window.removeEventListener("error", onError);
    }
  })()`);

  expect(result.errors).toEqual([]);
  expect(result.fitting.bodyOverflow).toBe(false);
  expect(result.fitting.insetLeft).toBe(25);
  expect(result.fitting.insetRight).toBe(25);
  expect(result.fitting.itemRight).toBe(result.fitting.footerRight);

  expect(result.overflowing.bodyOverflow).toBe(true);
  expect(result.overflowing.insetLeft).toBe(25);
  expect(result.overflowing.insetRight).toBe(25);
  expect(result.overflowing.itemRight).toBe(result.overflowing.footerRight);

  expect(result.collapsed.bodyOverflow).toBe(false);
  expect(result.collapsed.insetLeft).toBe(25);
  expect(result.collapsed.insetRight).toBe(25);
  expect(result.collapsed.itemRight).toBe(result.collapsed.footerRight);

  // Folder picker preserves its 28 px desktop inset (24 px DialogContent + 4 px px-1) both when
  // content fits and when it overflows.
  for (const tall of [false, true]) {
    await openFixture("folder-picker", { theme: "light", tall });
    const folder = await view.evaluate<{
      insetLeft: number;
      insetRight: number;
      itemRight: number;
      footerRight: number;
      bodyOverflow: boolean;
    }>(`(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const body = document.querySelector('[data-slot="folder-picker-dialog-body"]');
      const footer = document.querySelector('[data-slot="dialog-footer"] > div');
      const item = body.querySelector('[data-body-item="0"]');
      const d = dialog.getBoundingClientRect();
      const f = footer.getBoundingClientRect();
      const i = item.getBoundingClientRect();
      return {
        insetLeft: Math.round(i.left - d.left),
        insetRight: Math.round(d.right - i.right),
        itemRight: Math.round(i.right),
        footerRight: Math.round(f.right),
        bodyOverflow: body.scrollHeight > body.clientHeight + 1,
      };
    })()`);
    expect(folder.bodyOverflow).toBe(tall);
    expect(folder.insetLeft).toBe(29);
    expect(folder.insetRight).toBe(29);
    expect(folder.itemRight).toBe(folder.footerRight);
  }
}, 20_000);

test("long unbroken paths and target branches wrap inside confirmation headers without clipping", async () => {
  await openFixture("terminal-close", { width: 1280, height: 480 });
  const terminal = await view.evaluate<{
    dialogHorizontalOverflow: boolean;
    titleRight: number;
    headerRight: number;
    titleFits: boolean;
    closeHit: boolean;
  }>(`(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const title = header.querySelector('h2');
    const close = dialog.querySelector(':scope > button');
    const hr = header.getBoundingClientRect();
    const tr = title.getBoundingClientRect();
    const cr = close.getBoundingClientRect();
    const hit = document.elementFromPoint(
      Math.round((cr.left + cr.right) / 2),
      Math.round((cr.top + cr.bottom) / 2),
    );
    return {
      dialogHorizontalOverflow: dialog.scrollWidth > dialog.clientWidth + 1,
      titleRight: tr.right,
      headerRight: hr.right,
      titleFits: title.scrollWidth <= title.clientWidth + 1,
      closeHit: Boolean(hit && close.contains(hit)),
    };
  })()`);
  expect(terminal.dialogHorizontalOverflow).toBe(false);
  expect(terminal.titleFits).toBe(true);
  expect(terminal.titleRight).toBeLessThanOrEqual(terminal.headerRight + 1);
  expect(terminal.closeHit).toBe(true);

  await openFixture("git-conflict", { width: 1280, height: 480 });
  const conflictHeader = await view.evaluate<{
    dialogHorizontalOverflow: boolean;
    descFits: boolean;
    codeRight: number;
    headerRight: number;
  }>(`(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const header = dialog.querySelector('[data-slot="dialog-header"]');
    const desc = header.querySelector('p');
    const code = desc.querySelector('code');
    return {
      dialogHorizontalOverflow: dialog.scrollWidth > dialog.clientWidth + 1,
      descFits: desc.scrollWidth <= desc.clientWidth + 1,
      codeRight: code.getBoundingClientRect().right,
      headerRight: header.getBoundingClientRect().right,
    };
  })()`);
  expect(conflictHeader.dialogHorizontalOverflow).toBe(false);
  expect(conflictHeader.descFits).toBe(true);
  expect(conflictHeader.codeRight).toBeLessThanOrEqual(conflictHeader.headerRight + 1);
}, 20_000);

async function measureFooterActions() {
  return view.evaluate<{
    dialogHorizontalOverflow: boolean;
    footerBottomInset: number;
    bodyHeight: number;
    closeHit: boolean;
    buttons: Array<{
      label: string;
      top: number;
      insideDialog: boolean;
      labelFits: boolean;
      hit: boolean;
    }>;
  }>(`(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const body = dialog.querySelector('[data-slot="dialog-body"]');
    const footer = dialog.querySelector('[data-slot="dialog-footer"]');
    const close = dialog.querySelector(':scope > button');
    const dr = dialog.getBoundingClientRect();
    const fr = footer.getBoundingClientRect();
    const cr = close.getBoundingClientRect();
    const closeEl = document.elementFromPoint(
      Math.round((cr.left + cr.right) / 2),
      Math.round((cr.top + cr.bottom) / 2),
    );
    const buttons = [...footer.querySelectorAll('button')].map((button) => {
      const br = button.getBoundingClientRect();
      const hitEl = document.elementFromPoint(
        Math.round((br.left + br.right) / 2),
        Math.round((br.top + br.bottom) / 2),
      );
      return {
        label: button.textContent.trim(),
        top: Math.round(br.top),
        insideDialog: br.left >= dr.left && br.right <= dr.right && br.bottom <= dr.bottom,
        labelFits: button.scrollWidth <= button.clientWidth + 1,
        hit: Boolean(hitEl && button.contains(hitEl)),
      };
    });
    return {
      dialogHorizontalOverflow: dialog.scrollWidth > dialog.clientWidth + 1,
      footerBottomInset: Math.round(dr.bottom - fr.bottom),
      bodyHeight: Math.round(body.clientHeight),
      closeHit: Boolean(closeEl && close.contains(closeEl)),
      buttons,
    };
  })()`);
}

test.each([
  {
    variant: "git-conflict" as const,
    width: 580,
    height: 480,
    singleRow: true,
    minBodyHeight: 100,
    targetBranch: "origin/feature/implement-custom-action-settings",
    labels: ["Close", "Abort rebase", "Resolve conflicts"],
  },
  {
    variant: "git-conflict" as const,
    width: 568,
    height: 320,
    singleRow: true,
    minBodyHeight: 50,
    targetBranch: "origin/feature/implement-custom-action-settings",
    labels: ["Close", "Abort rebase", "Resolve conflicts"],
  },
  {
    variant: "git-conflict" as const,
    width: 390,
    height: 680,
    singleRow: false,
    minBodyHeight: 100,
    targetBranch: undefined,
    labels: ["Close", "Abort rebase", "Resolve conflicts"],
  },
  {
    variant: "git-conflict" as const,
    width: 320,
    height: 600,
    singleRow: false,
    minBodyHeight: 80,
    targetBranch: undefined,
    labels: ["Close", "Abort rebase", "Resolve conflicts"],
  },
  {
    variant: "discard-changes" as const,
    width: 580,
    height: 480,
    singleRow: true,
    minBodyHeight: 20,
    targetBranch: undefined,
    labels: ["Keep editing", "Discard changes"],
  },
  {
    variant: "discard-changes" as const,
    width: 390,
    height: 680,
    singleRow: true,
    minBodyHeight: 20,
    targetBranch: undefined,
    labels: ["Keep editing", "Discard changes"],
  },
  {
    variant: "discard-changes" as const,
    width: 320,
    height: 600,
    singleRow: false,
    minBodyHeight: 20,
    targetBranch: undefined,
    labels: ["Keep editing", "Discard changes"],
  },
])(
  "$variant keeps footer actions on one row when they fit and clickable at $width x $height",
  async ({ variant, width, height, singleRow, minBodyHeight, targetBranch, labels }) => {
    await openFixture(variant, { width, height, targetBranch });
    const measured = await measureFooterActions();

    expect(measured.dialogHorizontalOverflow).toBe(false);
    expect(measured.footerBottomInset).toBe(25);
    expect(measured.bodyHeight).toBeGreaterThanOrEqual(minBodyHeight);
    expect(measured.closeHit).toBe(true);
    expect(measured.buttons.map((button) => button.label)).toEqual([...labels]);
    const firstTop = measured.buttons[0]?.top;
    expect(firstTop).toBeDefined();
    for (const button of measured.buttons) {
      expect(button.insideDialog).toBe(true);
      expect(button.labelFits).toBe(true);
      expect(button.hit).toBe(true);
      if (singleRow && firstTop !== undefined) {
        expect(button.top).toBe(firstTop);
      }
    }
  },
  20_000,
);
