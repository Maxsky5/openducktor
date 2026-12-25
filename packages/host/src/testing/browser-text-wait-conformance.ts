import { Effect } from "effect";
import { connectAgent } from "./browser-agent-conformance-client";
import {
  type BrowserConformanceInput,
  evaluate,
  run,
  WAIT_TIMEOUT_MS,
  waitForPage,
  withSession,
  withTab,
} from "./browser-engine-conformance-support";

type WaitCase = {
  readonly name: string;
  /** The page content when the wait starts. `KID` is a page of another origin that shows "Saved". */
  readonly html: string;
  /** A script that runs during the wait. */
  readonly later?: string;
};

const SHOWN: readonly WaitCase[] = [
  { name: "the first match is hidden", html: `<p hidden>Saved</p><p>Saved</p>` },
  {
    name: "one of 1,000 matches shows",
    html: `${"<p hidden>Saved</p>".repeat(999)}<p>Saved</p>`,
  },
  { name: "two frames show it", html: `<iframe src="/kid"></iframe><iframe src="KID"></iframe>` },
  { name: "a cross-origin frame shows it", html: `<iframe src="KID"></iframe>` },
  {
    name: "a sandboxed frame shows it",
    html: `<iframe sandbox srcdoc="<p>Saved</p>"></iframe>`,
  },
  { name: "a summary shows it", html: "<details><summary>Saved</summary>Text</details>" },
  { name: "it has other spaces, case, and elements", html: "<p>S<b>AV</b>ed</p>" },
  {
    name: "a frame appears",
    html: "",
    later: `root.innerHTML = '<iframe src="KID"></iframe>'`,
  },
  {
    name: "a frame navigates",
    html: `<iframe src="/page"></iframe>`,
    later: `root.firstChild.src = "KID"`,
  },
  {
    name: "a frame leaves and the page shows it",
    html: `<iframe src="/page"></iframe>`,
    later: `root.innerHTML = "<p>Saved</p>"`,
  },
  {
    name: "a hidden frame shows",
    html: `<iframe style="visibility:hidden" src="KID"></iframe>`,
    later: `root.firstChild.style.visibility = "visible"`,
  },
];

const NOT_SHOWN: readonly WaitCase[] = [
  { name: "hidden elements", html: `<p hidden>Saved</p><dialog>Saved</dialog>` },
  { name: "a closed details element", html: "<details><summary>More</summary>Saved</details>" },
  {
    name: "attributes and names",
    html: `<button aria-label="Saved" title="Saved">x</button><input placeholder="Saved">`,
  },
  { name: "a script", html: "<script>/* Saved */</script><template>Saved</template>" },
  {
    name: "a frame without display",
    html: `<iframe style="display:none" src="KID"></iframe>`,
  },
  {
    name: "a frame without visibility",
    html: `<iframe style="visibility:hidden" src="KID"></iframe>`,
  },
  { name: "a frame without size", html: `<iframe width="0" height="0" src="/kid"></iframe>` },
];

/** How long a page shows its first content before the script of the case changes it. */
const CHANGE_DELAY_MS = 200;
/** Long enough for several checks of the page by Playwright. */
const NOT_SHOWN_WAIT_MS = 700;

/** Waits for "Saved" on a page with this content. Returns if the wait found the text. */
const waitForSaved = async (
  input: BrowserConformanceInput,
  { html, later }: WaitCase,
  timeoutMs: number,
): Promise<boolean> => {
  let found = false;
  await withTab(input, "/wait", async (tabId) => {
    const agent = await connectAgent(input, tabId);
    try {
      await withSession(input, tabId, async (session) => {
        await waitForPage(session, "Wait page");
        const kid = `${input.pages.origin.replace("127.0.0.1", "localhost")}/kid`;
        const content = JSON.stringify(html.replaceAll("KID", kid));
        const change = (later ?? "").replaceAll("KID", kid);
        await evaluate(
          session,
          `root.innerHTML = ${content}; setTimeout(() => { ${change} }, ${CHANGE_DELAY_MS}); true`,
        );
      });
      const result = await run(Effect.result(agent.page.waitFor({ text: "Saved" }, timeoutMs)));
      if (result._tag === "Failure" && result.failure.kind !== "timeout") throw result.failure;
      found = result._tag === "Success";
    } finally {
      await run(agent.page.close().pipe(Effect.andThen(agent.proxy.close())));
    }
  });
  return found;
};

const failedCases = async (
  input: BrowserConformanceInput,
  cases: readonly WaitCase[],
  expected: boolean,
  timeoutMs: number,
): Promise<string[]> => {
  const failed: string[] = [];
  for (const waitCase of cases) {
    if ((await waitForSaved(input, waitCase, timeoutMs)) !== expected) failed.push(waitCase.name);
  }
  return failed;
};

/** A text wait ends when the text shows anywhere on the page, as in a snapshot. */
export const verifyAgentTextWait = async (input: BrowserConformanceInput): Promise<void> => {
  const failed = await failedCases(input, SHOWN, true, WAIT_TIMEOUT_MS);
  if (failed.length > 0) throw new Error(`The wait missed the text when ${failed.join("; ")}.`);
};

/** A text wait reaches its limit when only hidden parts of the page have the text. */
export const verifyAgentTextWaitLimit = async (input: BrowserConformanceInput): Promise<void> => {
  const failed = await failedCases(input, NOT_SHOWN, false, NOT_SHOWN_WAIT_MS);
  if (failed.length > 0) throw new Error(`The wait ended for the text of ${failed.join("; ")}.`);
};
