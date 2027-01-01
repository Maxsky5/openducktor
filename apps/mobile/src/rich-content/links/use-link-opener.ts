import { useBrowserLink } from "@/rich-content/links/browser-owner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useCallback } from "react";
import { Linking } from "react-native";
import { useFeedbackStore } from "@/app-shell/app-services";
import { DEMO_LINK_NOTICE, useDemoNotice } from "@/features/demo/use-demo-notice";
import { useOptionalIsDemo } from "@/host-session/active-session-context";
import { classifyLink } from "./link-policy";
import { useSessionLinks } from "./session-links";

/** Opens a file link that a Markdown view shows. The path is decoded and can be absolute. */
export type FileLinkHandler = (path: string) => void;

/**
 * Returns the press handler of Markdown links. Session links open the session in the app. Web and
 * email links open in the device browser or mail app, file links go to `onFileLinkPress`, and
 * other links show the reason they stay closed. No link opens inside a WebView. The demo opens no web page: its links name fictional pages, so
 * they show `demoNotice` instead.
 */
export const useLinkOpener = (
  onFileLinkPress: FileLinkHandler | undefined,
  demoNotice: string = DEMO_LINK_NOTICE,
): ((href: string) => void) => {
  const { feedback } = useFeedbackStore();
  const demo = useOptionalIsDemo();
  const notice = useDemoNotice();
  const openBrowser = useBrowserLink();
  const sessionLinks = useSessionLinks();
  return useCallback(
    (href: string) => {
      const target = classifyLink(href);
      switch (target.kind) {
        case "session":
          if (sessionLinks === null) {
            feedback.show("warning", "Could not open session link", {
              description: "Open the session from the Sessions list.",
            });
            return;
          }
          sessionLinks.open(target.session);
          return;
        case "external":
          if (demo) {
            notice(demoNotice);
            return;
          }
          if (openBrowser(target.url)) return;
          Linking.openURL(target.url).catch((cause) =>
            feedback.show("error", "Could not open link", { description: errorMessage(cause) }),
          );
          return;
        case "file":
          if (onFileLinkPress === undefined) {
            feedback.show("warning", "Could not open file link", {
              description: `Open ${target.path} from the task files.`,
            });
            return;
          }
          onFileLinkPress(target.path);
          return;
        case "rejected":
          feedback.show("warning", "Could not open link", { description: target.reason });
          return;
      }
    },
    [openBrowser, demo, demoNotice, feedback, notice, onFileLinkPress, sessionLinks],
  );
};
