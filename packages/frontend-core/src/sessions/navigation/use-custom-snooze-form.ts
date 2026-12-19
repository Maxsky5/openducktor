import type { AgentChatRef } from "@openducktor/contracts";
import { useState } from "react";
import { useMinuteClock } from "../../lib/relative-time";
import { useMountedRef } from "../../lib/use-mounted-ref";
import {
  type CustomSnoozeFields,
  customSnoozeFields,
  customSnoozeStart,
  customSnoozeStatus,
  submitCustomSnooze,
} from "./session-snooze";
import { useSessionSnooze } from "./use-session-snooze";

/**
 * The Custom… snooze form of a conversation, for the desktop dialog and the phone sheet. The
 * fields start at tomorrow, 9:00 AM, when the form mounts. The status line states the wake time,
 * or the reason that the user must fix, and follows the minute clock. A failed submit keeps the
 * fields and shows the reason in the status line.
 */
export function useCustomSnoozeForm(chat: AgentChatRef) {
  const { set } = useSessionSnooze();
  const mounted = useMountedRef();
  const [fields, setFields] = useState(() => customSnoozeStart(Date.now()));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const now = useMinuteClock();
  return {
    fields,
    /** Changes the fields and clears the reason of a failed submit. */
    update(change: (current: CustomSnoozeFields) => CustomSnoozeFields) {
      setFields(change);
      setError(null);
    },
    /** The earliest day of the date field: today. */
    minDate: customSnoozeFields(now).date,
    status: error ?? customSnoozeStatus(fields, now),
    error,
    pending,
    /** Snoozes until the picked time. Resolves to true when the host took the snooze. */
    async submit(): Promise<boolean> {
      if (pending) return false;
      const reason = await submitCustomSnooze({
        fields,
        now: Date.now(),
        // Only a valid time reaches the host, so only a host call shows the pending state.
        snooze: (wakeAt) => {
          setError(null);
          setPending(true);
          return set(chat, wakeAt);
        },
      });
      // React ignores a state change of a closed form.
      setPending(false);
      if (reason !== null && mounted.current) setError(reason);
      return reason === null;
    },
  };
}
