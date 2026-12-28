// The stack header of a work view in the mobile app, as stack-header.tsx in
// apps/mobile/src/navigation and work-header-title.tsx in apps/mobile/src/features/work-owner:
// the Material toolbar of Android with Back in its 56 dp navigation box, the title at the start
// with an optional second line, such as the folder of a file, and Refresh.
import { ArrowLeft, RefreshCw } from "lucide-react";
import type { ReactElement } from "react";
import "./MobileHeader.css";
import "./StackHeader.css";

/** The stack header of a work view: Back, the title with an optional second line, and Refresh. */
export function StackHeader({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: string;
}): ReactElement {
  return (
    <div className="mob-header" data-kind="stack">
      <span className="mob-header-nav">
        <span className="mob-header-back" data-back="" data-feedback="opacity">
          <ArrowLeft />
        </span>
      </span>
      <span className="mob-stack-title">
        <strong>{title}</strong>
        {subtitle && <span>{subtitle}</span>}
      </span>
      <span className="mob-header-action">
        <RefreshCw />
      </span>
    </div>
  );
}
