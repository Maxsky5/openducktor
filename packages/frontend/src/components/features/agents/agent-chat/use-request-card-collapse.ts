import { type RefObject, useRef, useState } from "react";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";

type RequestCardCollapse = {
  isExpanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  contentRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
};

/**
 * Reset expansion before a returning chat paints.
 * Move focus to the header so it does not stay in hidden controls.
 */
export function useRequestCardCollapse(resetKey: string): RequestCardCollapse {
  const isActive = useSessionViewActive();
  const [state, setState] = useState({ resetKey, isActive, expanded: true });
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (state.resetKey !== resetKey || state.isActive !== isActive) {
    setState({
      resetKey,
      isActive,
      expanded: state.resetKey !== resetKey || isActive ? true : state.expanded,
    });
  }

  const onExpandedChange = (expanded: boolean): void => {
    if (!expanded && contentRef.current?.contains(document.activeElement)) {
      triggerRef.current?.focus();
    }
    setState({ resetKey, isActive, expanded });
  };

  return { isExpanded: state.expanded, onExpandedChange, contentRef, triggerRef };
}
