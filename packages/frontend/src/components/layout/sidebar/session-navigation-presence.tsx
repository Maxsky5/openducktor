import { sessionMotionKey } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { Fragment, type ReactElement, type ReactNode } from "react";
import type {
  SessionNavigationEntry,
  SessionNavigationGroup,
} from "@openducktor/frontend-core/sessions/navigation/session-navigation-read-model";
import { groupMotionProps, headerMotionProps, rowMotionProps } from "./session-motion-attributes";

// These elements carry the names that `SessionMotionScope` reads. The scope plays their motion.

/** The rows of one group, in its list, keyed by their motion key. */
export function SessionRowPresenceList({
  group,
  id,
  className,
  children,
}: {
  group: SessionNavigationGroup;
  id?: string;
  className?: string;
  /** Renders the `SessionRowPresence` of an entry. */
  children: (entry: SessionNavigationEntry) => ReactElement;
}): ReactElement {
  return (
    <ul id={id} className={className}>
      {group.entries.map((entry) => (
        <Fragment key={sessionMotionKey(entry)}>{children(entry)}</Fragment>
      ))}
    </ul>
  );
}

/** A session row. It has a position, so it can pass above the rows that it crosses. */
export function SessionRowPresence({
  entry,
  children,
}: {
  entry: SessionNavigationEntry;
  children: ReactNode;
}): ReactElement {
  return (
    <li {...rowMotionProps(entry)} className="relative">
      {children}
    </li>
  );
}

/** The section of a session group. */
export function SessionGroupPresence({
  groupId,
  label,
  className,
  children,
}: {
  groupId: SessionNavigationGroup["id"];
  label: string;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section {...groupMotionProps(groupId)} aria-label={label} className={className}>
      {children}
    </section>
  );
}

/** The header of a session group. It moves to its new place when the list changes. */
export function SessionGroupHeaderMotion({
  groupId,
  className,
  children,
}: {
  groupId: SessionNavigationGroup["id"];
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <div {...headerMotionProps(groupId)} className={className}>
      {children}
    </div>
  );
}
