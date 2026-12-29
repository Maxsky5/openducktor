import {
  elementKey,
  type EventSender,
  SENDER_KIND_TEXT,
  senderText,
  triggerName,
  type WorkflowElementKey,
} from "@openducktor/workflows";
import type { ViewportStore } from "@xyflow/react";
import type { EventEdgeData } from "../model/canvas-graph";
import type { CanvasEmphasis } from "./state-node";

/** Below this zoom, the event labels overlap and their text is too small to read. */
export const LABEL_MIN_ZOOM = 0.6;

/**
 * Whether the zoom shows every event label. The value changes only when the zoom crosses
 * `LABEL_MIN_ZOOM`, so a zoom step does not render the edges again.
 */
export const selectZoomShowsLabels = (state: Pick<ViewportStore, "transform">): boolean =>
  state.transform[2] >= LABEL_MIN_ZOOM;

/**
 * The edges of the selected event keep their labels at any zoom. The edges that a selected state
 * highlights do not, because a busy state relates to most events and their labels overlap.
 */
export const showsEdgeLabel = (zoomShowsLabels: boolean, emphasis: CanvasEmphasis): boolean =>
  zoomShowsLabels || emphasis === "selected";

/** What triggers a transition, by the rule of the lists, so a line reads as its row. */
const triggerText = (
  senders: readonly EventSender[],
  roleLabels: ReadonlyMap<string, string>,
): string =>
  triggerName(senders.map((sender) => senderText(sender, roleLabels))) ?? "No trigger yet";

/**
 * The sources of an entry, after its name: "from any state", or "from 4 states". Other lines have
 * none. The tooltip names each source.
 */
export const entrySources = (
  data: Pick<EventEdgeData, "kind" | "sourceLabels" | "fromAnyState">,
): string | null => {
  if (data.kind !== "entry" || data.sourceLabels.length === 0) return null;
  if (data.fromAnyState) return "from any state";
  const [only] = data.sourceLabels;
  return data.sourceLabels.length === 1
    ? `from ${only}`
    : `from ${data.sourceLabels.length} states`;
};

/** The one-line label of a line in plain words: what triggers its transition. */
export const edgeLabelText = (
  data: EventEdgeData,
  roleLabels: ReadonlyMap<string, string>,
): string => {
  // A named transition shows its name. Else its triggers name it. The tooltip names the sources.
  const name = data.label ?? triggerText(data.senders, roleLabels);
  const sources = entrySources(data);
  return sources === null ? name : `${name} · ${sources}`;
};

/** The tooltip of a line: its transition ID with its source states and what triggers it. */
export const edgeTitle = (data: EventEdgeData, roleLabels: ReadonlyMap<string, string>): string => {
  const named = data.senders.map(
    (sender) => `${SENDER_KIND_TEXT[sender.kind]} ${senderText(sender, roleLabels)}`,
  );
  const transition =
    data.eventId === null
      ? []
      : [`Transition ${data.eventId}: ${named.length > 0 ? named.join(", ") : "no trigger yet"}`];
  const sources = data.sourceLabels.length > 0 ? [`From: ${data.sourceLabels.join(", ")}`] : [];
  const approval =
    data.actionId === null
      ? []
      : [`${data.label}: approves the work. The task then moves to Done.`];
  const reset = data.resets ? ["Resets the work before the move."] : [];
  return [...approval, ...transition, ...sources, ...reset].join("\n");
};

/** What a click on a line selects: its approval button, or its transition. */
export const lineSelection = ({
  eventId,
  actionId,
}: Pick<EventEdgeData, "eventId" | "actionId">): WorkflowElementKey | null => {
  if (actionId !== null) return elementKey("action", actionId);
  return eventId === null ? null : elementKey("event", eventId);
};
