import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  answerBrowserPrompt,
  uploadBrowserFiles,
} from "@openducktor/frontend-core/browser/browser-prompts";
import type { BrowserPromptAnswer, BrowserTabSummary } from "@openducktor/contracts";
import { type ReactElement, type RefObject, useCallback } from "react";
import {
  useClientConnection,
  useHostClient,
} from "@openducktor/frontend-core/connection/client-connection-react";
import type { ElectronBrowserBridge } from "@/lib/shell-bridge";
import type { BrowserPromptOf } from "./components/browser-component-types";
import { BrowserDialogPrompt } from "./components/browser-dialog-prompt";
import { BrowserFileChooserBar } from "./components/browser-file-chooser-bar";
import { BrowserPermissionBar } from "./components/browser-permission-bar";
import { useBrowserAsyncAction } from "./components/use-browser-async-action";
import { useBrowserRuntime } from "./browser-runtime";

/** Permission and file prompts of a tab. They show as bars between the toolbar and the page. */
export function BrowserTabPromptBars({
  tab,
  bridge,
}: {
  tab: BrowserTabSummary;
  bridge: ElectronBrowserBridge | null;
}): ReactElement {
  const hostClient = useHostClient();
  return (
    <>
      {tab.prompts.map((prompt) => {
        if (prompt.kind === "permission") {
          return (
            <BrowserPermissionBar
              key={prompt.promptId}
              prompt={prompt}
              onAnswer={(allow) =>
                answerBrowserPrompt(hostClient, tab, prompt.promptId, {
                  kind: "permission",
                  allow,
                })
              }
            />
          );
        }
        if (prompt.kind === "file_chooser") {
          return <FileChooserBar key={prompt.promptId} tab={tab} prompt={prompt} bridge={bridge} />;
        }
        return null;
      })}
    </>
  );
}

/** The dialog of a tab. It draws over the page in its overlay. */
export function BrowserTabPromptOverlays({
  tab,
  keyboard,
}: {
  tab: BrowserTabSummary;
  keyboard?: RefObject<HTMLTextAreaElement | null>;
}): ReactElement | null {
  const { focus } = useBrowserRuntime();
  const hostClient = useHostClient();
  const { tabId } = tab;
  const returnFocus = useCallback(() => {
    if (keyboard) keyboard.current?.focus({ preventScroll: true });
    else focus.focusPage(tabId, { fromKeyboard: false });
  }, [focus, tabId, keyboard]);
  const dialog = tab.prompts.find(
    (prompt): prompt is BrowserPromptOf<"dialog" | "leave_page"> =>
      prompt.kind === "dialog" || prompt.kind === "leave_page",
  );
  return dialog ? (
    <BrowserDialogPrompt
      key={dialog.promptId}
      prompt={dialog}
      keyboard={keyboard}
      pageUrl={tab.url}
      onAnswer={(answer) => answerBrowserPrompt(hostClient, tab, dialog.promptId, answer)}
      returnFocus={returnFocus}
    />
  ) : null;
}

/** Answers a file chooser with the OS file dialog. */
function FileChooserBar({
  tab,
  prompt,
  bridge,
}: {
  tab: Pick<BrowserTabSummary, "runnerId" | "tabId">;
  prompt: BrowserPromptOf<"file_chooser">;
  bridge: ElectronBrowserBridge | null;
}): ReactElement {
  const action = useBrowserAsyncAction();
  const { host, stagedFiles } = useClientConnection();
  const answer = (value: BrowserPromptAnswer) =>
    answerBrowserPrompt(host.client, tab, prompt.promptId, value);
  return (
    <BrowserFileChooserBar
      prompt={prompt}
      busy={action.pending}
      error={action.error}
      onCancel={() => void action.run(() => answer({ kind: "file_chooser", paths: [] }))}
      onChooseFiles={() =>
        void action.run(async () => {
          if (!bridge) {
            const files = await chooseFiles(prompt);
            return uploadBrowserFiles(
              { ...tab, promptId: prompt.promptId },
              prompt.multiple,
              files,
              stagedFiles.stage,
              answer,
            ).catch((cause: unknown) => {
              // Cancelling a partial upload removes the prompt and its inline error.
              toast.error("Could not upload files", { description: errorMessage(cause) });
            });
          }
          const paths = await bridge.pickFiles({
            multiple: prompt.multiple,
            accept: prompt.accept,
          });
          // A closed OS dialog keeps the bar, so the user can choose again or cancel.
          if (paths.length > 0) await answer({ kind: "file_chooser", paths });
        })
      }
    />
  );
}

function chooseFiles(prompt: BrowserPromptOf<"file_chooser">): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = prompt.multiple;
    input.accept = prompt.accept.join(",");
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}
