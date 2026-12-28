// The notification of OperationToast.tsx while its operation runs: each step goes from pending to
// running to complete, the count follows, and the title then tells the result.
import { must } from "../../motion/dom";
import type { Scene } from "../../motion/scene";
import { setToastStep } from "../shell/startup-toast";

/** The steps that move the notification of a background operation. */
type OperationProgress = {
  /** The step `id` runs from `at` for `seconds`. Returns the time when the step is complete. */
  step: (id: string, at: number, seconds: number) => number;
  succeed: (at: number) => void;
};

/** The notification that notify.ts adds to `stack`. Each change finds it at its time. */
export function operationProgress(scene: Scene, stack: HTMLElement): OperationProgress {
  const toast = (): HTMLElement => must(stack, "[data-operation-toast]");
  const setStep = (id: string, state: "running" | "completed", at: number): void =>
    scene.at(at, () => setToastStep(toast(), id, state));
  return {
    step: (id, at, seconds) => {
      setStep(id, "running", at);
      setStep(id, "completed", at + seconds);
      return at + seconds;
    },
    succeed: (at) =>
      scene.at(at, () => {
        toast().dataset.phase = "ready";
      }),
  };
}
