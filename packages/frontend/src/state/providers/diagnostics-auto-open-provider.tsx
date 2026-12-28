import { createContext, type PropsWithChildren, type ReactElement, useState } from "react";
import { useRequiredContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import {
  createDiagnosticsAutoOpenOwner,
  type DiagnosticsAutoOpenOwner,
} from "@/state/diagnostics/diagnostics-auto-open";

const DiagnosticsAutoOpenContext = createContext<DiagnosticsAutoOpenOwner | null>(null);

/** Keeps one automatic-opening owner for the app session, so a remounted panel does not open again. */
export function DiagnosticsAutoOpenProvider({ children }: PropsWithChildren): ReactElement {
  const [owner] = useState(createDiagnosticsAutoOpenOwner);
  return (
    <DiagnosticsAutoOpenContext.Provider value={owner}>
      {children}
    </DiagnosticsAutoOpenContext.Provider>
  );
}

export const useDiagnosticsAutoOpenOwner = (): DiagnosticsAutoOpenOwner =>
  useRequiredContext(DiagnosticsAutoOpenContext, "useDiagnosticsAutoOpenOwner");
