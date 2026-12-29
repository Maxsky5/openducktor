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
  bodyHasBleedAttr: boolean;
  bodyGutterVar: string;
  aboveHeaderHitInBody: boolean;
  belowFooterHitInBody: boolean;
  closeButtonHit: boolean;
};
type InsetSnapshot = {
  insetLeft: number;
  insetRight: number;
  itemRight: number;
  footerRight: number;
  bodyOverflow: boolean;
};
type Variant =
  | "default-form"
  | "default-direct"
  | "bare-default"
  | "p0-form"
  | "folder-picker"
  | "media-preview"
  | "terminal-close"
  | "git-conflict"
  | "discard-changes";

const BROWSER_HELPERS = `<script>
  window.isHit = (el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(
      Math.round((r.left + r.right) / 2),
      Math.round((r.top + r.bottom) / 2),
    );
    return Boolean(hit && el.contains(hit));
  };
  window.hasHorizontalOverflow = (el) => el.scrollWidth > el.clientWidth + 1;
  // The scroll width of a dialog is not exact in Safari 18, so this reads what the user can see.
  window.dialogOverflowsSideways = (dialog) => {
    dialog.scrollLeft = 1000;
    const moved = dialog.scrollLeft !== 0;
    dialog.scrollLeft = 0;
    const edge = dialog.getBoundingClientRect();
    return (
      moved ||
      [...dialog.children].some((child) => {
        const { left, right } = child.getBoundingClientRect();
        return left < edge.left || right > edge.right || window.hasHorizontalOverflow(child);
      })
    );
  };
  window.waitFrames = async (count) => {
    for (let i = 0; i < count; i += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  };
</script>`;

let view: Bun.WebView;
let app: Bun.Server<unknown>;
let currentWidth = 0;
let currentHeight = 0;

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

// Compile the real frontend CSS, start one browser concurrently, and load the fixture page once.
beforeAll(async () => {
  const stylesPromise = compileFrontendStyles();
  view = createTestWebView();
  const css = await stylesPromise;
  app = await serveFixturePage(
    new URL("../../../frontend/src/components/ui/dialog-scroll.fixture.tsx", import.meta.url),
    `<style>${css}</style>${BROWSER_HELPERS}`,
  );
  await view.navigate(app.url.href);
  await view.evaluate(`(async () => {
    for (let attempt = 0; attempt < 60 && !window.setFixture; attempt += 1) {
      await window.waitFrames(1);
    }
    if (!window.setFixture) throw new Error("Dialog fixture host did not mount.");
  })()`);
}, 30_000);

afterAll(() => {
  view.close();
  app.stop(true);
});

async function openFixture(
  variant: Variant,
  options?: {
    theme?: "light" | "dark";
    tall?: boolean;
    resize?: boolean;
    width?: number;
    height?: number;
    targetBranch?: string | undefined;
  },
): Promise<void> {
  const width = options?.width ?? 1280;
  const height = options?.height ?? 480;
  if (width !== currentWidth || height !== currentHeight) {
    await view.resize(width, height);
    currentWidth = width;
    currentHeight = height;
  }
  const selection = JSON.stringify({
    variant,
    theme: options?.theme ?? "light",
    tall: options?.tall,
    resize: options?.resize,
    targetBranch: options?.targetBranch,
  });
  await view.evaluate(`(async () => {
    window.setFixture(${selection});
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    if (!dialog) throw new Error("Dialog content did not mount.");
    // Finish the open scale animation so production dialogs are measured at their settled size.
    for (const animation of dialog.getAnimations()) animation.finish();
    // Wait two frames so ResizeObserver syncs any scrollbar gutter before measurements.
    await window.waitFrames(2);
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
      const midX = Math.round((d.left + d.right) / 2);
      const aboveHeaderEl = h.top - d.top > 4
        ? document.elementFromPoint(midX, Math.round((d.top + h.top) / 2))
        : null;
      const belowFooterEl = d.bottom - f.bottom > 4
        ? document.elementFromPoint(midX, Math.round((f.bottom + d.bottom) / 2))
        : null;
      return {
        dialog: d,
        header: h,
        body: b,
        footer: f,
        close: rect(close),
        firstItem: rect(firstItem),
        dialogScrollTop: dialog.scrollTop,
        bodyScrollTop: body.scrollTop,
        bodyHorizontalOverflow: window.hasHorizontalOverflow(body),
        bodyHasBleedAttr: body.hasAttribute("data-dialog-bleed"),
        bodyGutterVar: body.style.getPropertyValue("--dialog-scrollbar-gutter").trim(),
        aboveHeaderHitInBody: Boolean(aboveHeaderEl && body.contains(aboveHeaderEl)),
        belowFooterHitInBody: Boolean(belowFooterEl && body.contains(belowFooterEl)),
        closeButtonHit: window.isHit(close),
      };
    };
    const before = snapshot();
    body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) / 2);
    return { before, scrolled: snapshot() };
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

    // DialogBody owns scrolling while DialogContent stays fixed without horizontal overflow.
    expect(scrolled.dialogScrollTop).toBe(0);
    expect(scrolled.bodyScrollTop).toBeGreaterThan(0);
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
      expect(before.bodyHasBleedAttr).toBe(true);
      expect(Math.round(before.body.left - before.dialog.left)).toBe(1);
      expect(Math.round(before.firstItem.left)).toBe(Math.round(before.header.left));
      expect(Math.round(before.firstItem.right)).toBe(Math.round(before.footer.right));
    } else {
      // Non-bleeding bodies skip gutter observation so p-0 dialogs pay no extra ResizeObserver cost.
      expect(before.bodyHasBleedAttr).toBe(false);
      expect(before.bodyGutterVar).toBe("");
    }
  },
  20_000,
);

test("padded bodies keep the same right inset with and without vertical overflow", async () => {
  // Check both resize=true (.t-resize sets scrollbar-gutter: stable) and resize=false so Chromium
  // CI exercises live 0 -> gutter -> 0 observer transitions too.
  for (const resize of [true, false]) {
    await openFixture("default-form", { theme: "light", tall: false, resize });
    const result = await view.evaluate<{
      errors: string[];
      fitting: InsetSnapshot;
      overflowing: InsetSnapshot;
      collapsed: InsetSnapshot;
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
      try {
        const fitting = measure();
        // Wait three frames: frame 1 layout/ResizeObserver queues the gutter sync rAF, frame 2 runs
        // it, and frame 3 reflects the updated padding-right.
        window.setTallContent?.(true);
        await window.waitFrames(3);
        const overflowing = measure();
        window.setTallContent?.(false);
        await window.waitFrames(3);
        const collapsed = measure();
        return { errors, fitting, overflowing, collapsed };
      } finally {
        window.removeEventListener("error", onError);
      }
    })()`);

    expect(result.errors).toEqual([]);
    for (const [snapshot, expectOverflow] of [
      [result.fitting, false],
      [result.overflowing, true],
      [result.collapsed, false],
    ] as const) {
      expect(snapshot.bodyOverflow).toBe(expectOverflow);
      expect(snapshot.insetLeft).toBe(25);
      expect(snapshot.insetRight).toBe(25);
      expect(snapshot.itemRight).toBe(snapshot.footerRight);
    }
  }

  // Real FolderPickerDialog keeps its 20 px desktop inset (and 16 px mobile inset)
  // aligned with its footer both when DialogBody fits and when a short viewport forces it to scroll.
  for (const { width, height, expectedInset, expectBodyOverflow } of [
    { width: 1280, height: 480, expectedInset: 21, expectBodyOverflow: false },
    { width: 1280, height: 300, expectedInset: 21, expectBodyOverflow: true },
    { width: 390, height: 680, expectedInset: 17, expectBodyOverflow: false },
  ]) {
    await openFixture("folder-picker", { theme: "light", width, height });
    const folder = await view.evaluate<{
      insetLeft: number;
      insetRight: number;
      fieldLeft: number;
      fieldRight: number;
      footerLeft: number;
      footerRight: number;
      bodyOverflow: boolean;
      bodyHorizontalOverflow: boolean;
    }>(`(() => {
      const body = document.querySelector('[data-slot="folder-picker-dialog-body"]');
      const dialog = body.closest('[data-slot="dialog-content"]');
      const footer = [...dialog.querySelectorAll('[data-slot="dialog-footer"] button')];
      const field = body.querySelector('form').getBoundingClientRect();
      const d = dialog.getBoundingClientRect();
      const f = footer[0].getBoundingClientRect();
      const confirm = footer.at(-1).getBoundingClientRect();
      return {
        insetLeft: Math.round(field.left - d.left),
        insetRight: Math.round(d.right - field.right),
        fieldLeft: Math.round(field.left),
        fieldRight: Math.round(field.right),
        footerLeft: Math.round(f.left),
        footerRight: Math.round(confirm.right),
        bodyOverflow: body.scrollHeight > body.clientHeight + 1,
        bodyHorizontalOverflow: window.hasHorizontalOverflow(body),
      };
    })()`);
    expect(folder.bodyOverflow).toBe(expectBodyOverflow);
    expect(folder.bodyHorizontalOverflow).toBe(false);
    expect(folder.insetLeft).toBe(expectedInset);
    expect(folder.insetRight).toBe(expectedInset);
    expect(folder.fieldLeft).toBe(folder.footerLeft);
    expect(folder.fieldRight).toBe(folder.footerRight);
  }

  // Real MediaPreviewDialog preserves its 20 px desktop / 16 px mobile insets via DialogBody bleed.
  for (const { width, height, expectedInset } of [
    { width: 1280, height: 480, expectedInset: 21 },
    { width: 390, height: 680, expectedInset: 17 },
  ]) {
    await openFixture("media-preview", { theme: "light", width, height });
    const media = await view.evaluate<{
      insetLeft: number;
      insetRight: number;
      bodyHorizontalOverflow: boolean;
    }>(`(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const body = dialog.querySelector('[data-slot="dialog-body"]');
      const stage = body.firstElementChild;
      const d = dialog.getBoundingClientRect();
      const s = stage.getBoundingClientRect();
      return {
        insetLeft: Math.round(s.left - d.left),
        insetRight: Math.round(d.right - s.right),
        bodyHorizontalOverflow: window.hasHorizontalOverflow(body),
      };
    })()`);
    expect(media.bodyHorizontalOverflow).toBe(false);
    expect(media.insetLeft).toBe(expectedInset);
    expect(media.insetRight).toBe(expectedInset);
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
    return {
      dialogHorizontalOverflow: window.dialogOverflowsSideways(dialog),
      titleRight: title.getBoundingClientRect().right,
      headerRight: header.getBoundingClientRect().right,
      titleFits: !window.hasHorizontalOverflow(title),
      closeHit: window.isHit(close),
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
      dialogHorizontalOverflow: window.dialogOverflowsSideways(dialog),
      descFits: !window.hasHorizontalOverflow(desc),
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
    const buttons = [...footer.querySelectorAll('button')].map((button) => {
      const br = button.getBoundingClientRect();
      return {
        label: button.textContent.trim(),
        top: Math.round(br.top),
        insideDialog: br.left >= dr.left && br.right <= dr.right && br.bottom <= dr.bottom,
        labelFits: !window.hasHorizontalOverflow(button),
        hit: window.isHit(button),
      };
    });
    return {
      dialogHorizontalOverflow: window.dialogOverflowsSideways(dialog),
      footerBottomInset: Math.round(dr.bottom - fr.bottom),
      bodyHeight: Math.round(body.clientHeight),
      closeHit: window.isHit(close),
      buttons,
    };
  })()`);
}

const FOOTER_LABELS = {
  "git-conflict": ["Close", "Abort rebase", "Resolve conflicts"],
  "discard-changes": ["Keep editing", "Discard changes"],
} as const;

type FooterCase = {
  variant: keyof typeof FOOTER_LABELS;
  width: number;
  height: number;
  singleRow: boolean;
  minBodyHeight: number;
  targetBranch?: string;
};

const FOOTER_CASES: FooterCase[] = [
  {
    variant: "git-conflict",
    width: 580,
    height: 480,
    singleRow: true,
    minBodyHeight: 100,
    targetBranch: "origin/feature/implement-custom-action-settings",
  },
  {
    variant: "git-conflict",
    width: 568,
    height: 320,
    singleRow: true,
    minBodyHeight: 50,
    targetBranch: "origin/feature/implement-custom-action-settings",
  },
  { variant: "git-conflict", width: 390, height: 680, singleRow: false, minBodyHeight: 100 },
  // The wider system font of macOS 15 wraps the title and the text once more, 48 px in total.
  { variant: "git-conflict", width: 320, height: 600, singleRow: false, minBodyHeight: 50 },
  { variant: "discard-changes", width: 580, height: 480, singleRow: true, minBodyHeight: 20 },
  { variant: "discard-changes", width: 390, height: 680, singleRow: false, minBodyHeight: 20 },
  { variant: "discard-changes", width: 320, height: 600, singleRow: false, minBodyHeight: 20 },
];

test.each(FOOTER_CASES)(
  "$variant keeps footer actions on one row when they fit and clickable at $width x $height",
  async ({ variant, width, height, singleRow, minBodyHeight, targetBranch }) => {
    await openFixture(variant, { width, height, targetBranch });
    const measured = await measureFooterActions();

    expect(measured.dialogHorizontalOverflow).toBe(false);
    expect(measured.footerBottomInset).toBe(25);
    expect(measured.bodyHeight).toBeGreaterThanOrEqual(minBodyHeight);
    expect(measured.closeHit).toBe(true);
    expect(measured.buttons.map((button) => button.label)).toEqual([...FOOTER_LABELS[variant]]);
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
