// A toast of the mobile app, as feedback-host.tsx and toast-parts.tsx in apps/mobile/src/feedback:
// a card near the top of the screen, under the tallest top bar. The first line holds the success
// icon, the title, and Dismiss. The details start under the title. A scene finds the toast by
// `data-toast` and shows or hides it.
import { Check, CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import type { ReactElement } from "react";
import "./MobileToast.css";

/** The icon of each kind, as KIND_ICONS of feedback-host.tsx names it. */
export const TOAST_ICONS = {
  success: Check,
  info: Info,
  warning: TriangleAlert,
  error: CircleAlert,
} as const;

type MobileToastProps = {
  message: string;
  description?: string;
  /** The hook that a scene uses to find the toast. */
  toast?: string;
  hidden?: boolean | undefined;
};

export function MobileToast({
  message,
  description,
  toast,
  hidden,
}: MobileToastProps): ReactElement {
  return (
    <div className="mob-toast" hidden={hidden} data-toast={toast}>
      <div className="mob-toast-head">
        <span className="mob-toast-icon">
          <TOAST_ICONS.success />
        </span>
        <strong className="mob-toast-title">{message}</strong>
        <span className="mob-toast-close">
          <X />
        </span>
      </div>
      {description && <p className="mob-toast-details">{description}</p>}
    </div>
  );
}
