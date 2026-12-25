import { Effect } from "effect";
import type { BrowserEnginePort } from "../../ports/browser-engine-port";
import type { BrowserPromptBook } from "./browser-prompt-book";
import { BrowserServiceError } from "./browser-service-error";

/** The open prompts that keep an agent from the page of a tab. */
export const createBrowserAgentPageChecks = ({
  engine,
  prompts,
}: {
  engine: Pick<BrowserEnginePort, "showsPagesToUser">;
  prompts: Pick<BrowserPromptBook, "find">;
}) => {
  /** Fails while the tab shows a certificate warning. Only the user can pass it. */
  const checkCertificate = (tabId: string, operation: string) => {
    const prompt = prompts.find(tabId, "certificate");
    return prompt
      ? Effect.fail(
          new BrowserServiceError({
            code: "browser_certificate_error",
            operation,
            message: `The page at ${prompt.url} has a certificate error (${prompt.error}). Agents cannot bypass it. ${
              engine.showsPagesToUser
                ? "Ask the user to choose Proceed to this site in the tab."
                : "The web runner does not show agent tabs to the user, so use a page with a valid certificate."
            }`,
            tabId,
          }),
        )
      : Effect.void;
  };

  /** Fails while a JS dialog is open. It blocks the page, so an action would only reach its limit. */
  const checkDialog = (tabId: string, operation: string) => {
    const dialog = prompts.find(tabId, "dialog");
    return dialog
      ? Effect.fail(
          new BrowserServiceError({
            code: "browser_action_failed",
            operation,
            message: `The action did not run, because a JS ${dialog.type} dialog blocks tab ${tabId}: ${JSON.stringify(dialog.message)}. Answer it with odt_browser_dialog, then try again.`,
            tabId,
          }),
        )
      : Effect.void;
  };

  return { checkCertificate, checkDialog };
};
