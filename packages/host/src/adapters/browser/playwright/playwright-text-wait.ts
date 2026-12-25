import type { Frame, Page } from "playwright-core";

type WaitOptions = { readonly timeout: number; readonly signal: AbortSignal };

/** The `iframe` elements that hold a frame, from the frame itself up to the page. */
const frameOwners = async (frame: Frame) => {
  const owners: Awaited<ReturnType<Frame["frameElement"]>>[] = [];
  for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
    owners.push(await current.frameElement());
  }
  return owners;
};

/**
 * Waits until the frame shows the text. Hidden matches do not count. A closed `details` element
 * matches text that it does not show, so it does not count itself.
 *
 * An element in a hidden `iframe` still has a box, so Playwright calls it visible. The text counts
 * only while each `iframe` around it shows too.
 */
const waitForTextInFrame = async (frame: Frame, text: string, options: WaitOptions) => {
  const match = frame
    .getByText(text)
    .and(frame.locator(":not(details:not([open]))"))
    .filter({ visible: true })
    .first();
  for (;;) {
    const owners = await frameOwners(frame);
    try {
      for (const owner of owners) await owner.waitForElementState("visible", options);
      await match.waitFor({ state: "visible", ...options });
      const shown = await Promise.all(owners.map((owner) => owner.isVisible()));
      if (shown.every(Boolean)) return;
    } finally {
      for (const owner of owners) await owner.dispose();
    }
  }
};

/**
 * Waits until any frame of the page shows the text, as in a snapshot. Each frame has its own wait,
 * because a Playwright locator fails when two frames match, and a frame that does not answer must
 * not hold the others.
 */
export const waitForVisibleText = async (
  page: Page,
  text: string,
  timeout: number,
): Promise<void> => {
  const ended = new AbortController();
  const options = { timeout, signal: ended.signal };
  const found = Promise.withResolvers<void>();
  const watch = (frame: Frame): void => {
    waitForTextInFrame(frame, text, options).then(found.resolve, (cause: unknown) => {
      // The main frame lives as long as the page, so its wait reports the time limit and a closed
      // page. The wait of another frame can also end because that frame left the page.
      if (frame === page.mainFrame()) found.reject(cause);
    });
  };
  page.on("frameattached", watch);
  try {
    for (const frame of page.frames()) watch(frame);
    await found.promise;
  } finally {
    page.off("frameattached", watch);
    ended.abort();
  }
};
