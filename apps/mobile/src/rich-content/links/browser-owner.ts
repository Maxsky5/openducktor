import { createContext, use, useCallback } from "react";
import { useRouter } from "expo-router";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { routes, type WorkOwnerParams } from "@/navigation/routes";
import { useFeedbackStore } from "@/app-shell/app-services";

export const BrowserOwner = createContext<WorkOwnerParams | null>(null);
export function useBrowserLink() {
  const owner = use(BrowserOwner);
  const router = useRouter();
  const { feedback } = useFeedbackStore();
  return useCallback(
    (href: string) => {
      const address = loopbackLink(href);
      if (!address) return false;
      if (owner) router.push(routes.browser(owner, address));
      else feedback.show("warning", "Open a task or session to use a runner port.");
      return true;
    },
    [feedback, owner, router],
  );
}
