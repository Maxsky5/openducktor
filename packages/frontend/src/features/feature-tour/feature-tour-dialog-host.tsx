import { type ReactElement, Suspense } from "react";
import { useDialogPresence } from "@/components/ui/dialog";
import { createLazyView } from "@/lib/lazy-view";
import { useFeatureTourState } from "./feature-tour-context";
import { featureTourDialogLoader } from "./feature-tour-dialog-loader";

const FeatureTourDialog = createLazyView(featureTourDialogLoader);

/** Mounts the tour while it is open or closing. Mount it inside `TaskWorkflowActionsProvider`. */
export function FeatureTourDialogHost(): ReactElement | null {
  const { open } = useFeatureTourState();
  const mounted = useDialogPresence(open);
  if (!mounted) return null;
  return (
    <Suspense fallback={null}>
      <FeatureTourDialog />
    </Suspense>
  );
}
