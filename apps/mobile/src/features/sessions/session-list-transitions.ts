import { sessionMotionKey } from "@openducktor/frontend-core/sessions/navigation/session-entry-presentation";
import { createContext, type RefObject } from "react";
import type { SharedValue } from "react-native-reanimated";
import type { SessionListItem } from "./session-list-model";
import type { SessionScope } from "./session-scope";

export type SessionListView = {
  scope: SessionScope;
  workspaceId: string | null;
  query: string;
  grouped: boolean;
};

type ExitFade = { opacity: SharedValue<number>; removeCopy: () => void };

export type SessionGlide = { offset: number; translation: SharedValue<number> };
type Position = { offset: number; lift: boolean; translation: SharedValue<number> | undefined };

export type SessionCellMotion =
  | ({ kind: "move"; opacity?: SharedValue<number> | undefined } & Position)
  | ({ kind: "return" } & Position & ExitFade)
  | { kind: "measuring" }
  | { kind: "enter"; delay: boolean };

type Reclaim = (animate: boolean) => ExitFade;
type SetMotion = (motion: SessionCellMotion | null) => void;
type RowSource = { tag: number; height: number };
export type SessionExit = {
  item: Exclude<SessionListItem, { type: "issue" }>;
  top: number;
  translation: SharedValue<number> | undefined;
  source?: RowSource | undefined;
};
type Cell = {
  top: number;
  setMotion: SetMotion;
  glide: RefObject<SessionGlide | null> | undefined;
  readSource: (() => RowSource | undefined) | undefined;
};
type Place = Cell & { item: SessionExit["item"] };
const NO_EXITS: readonly SessionExit[] = [];

export const sessionListKey = (item: SessionListItem): string =>
  item.type === "entry" ? sessionMotionKey(item.entry) : item.key;

// A task can lose its list key when it needs input. Follow its session key then.
function findRow<T>(rows: Map<string, T>, item: SessionListItem, key = sessionListKey(item)) {
  return rows.get(key) ?? (key !== item.key ? rows.get(item.key) : undefined);
}

function indexRow<T>(rows: Map<string, T>, item: SessionListItem, key: string, value: T) {
  rows.set(key, value);
  if (key !== item.key) rows.set(item.key, value);
}

/**
 * FlashList can place a cell several times before it commits a layout. Compare only the
 * committed places, and only for the cells it renders. A recycled cell can show another row.
 */
export function createSessionListTransitions() {
  const cells = new Map<number, Cell>();
  const fading = new Map<string, { exit: SessionExit; reclaim: Reclaim }>();
  const animated = new WeakSet<SetMotion>();
  let previous: readonly SessionListItem[] | undefined;
  // A filter, scope or grouping change replaces the view without row motion.
  let previousView: SessionListView | undefined;
  let places = new Map<string, Place>();
  let changed = false;
  let anchorCorrection = 0;

  function startMotion(setMotion: SetMotion, motion: SessionCellMotion) {
    animated.add(setMotion);
    setMotion(motion);
  }

  function collectExits(next: Map<string, unknown>, preparing: boolean): readonly SessionExit[] {
    const exits: SessionExit[] = [];

    for (const [key, { item, top, glide, readSource }] of places) {
      if (key !== sessionListKey(item) || findRow(next, item, key)) continue;
      const active = glide?.current;
      exits.push({
        item,
        top: top + anchorCorrection + (active?.offset ?? 0),
        translation: active?.translation,
        source: preparing ? readSource?.() : undefined,
      });
    }
    return exits;
  }

  return {
    // FlashList can paint the shorter list before its final layout. Keep departing rows
    // visible during measurement, then use the committed positions for the fade.
    prepareRemoval(items: readonly SessionListItem[], view?: SessionListView) {
      if (!previous || items.length >= previous.length || previousView !== view) return null;
      const next = new Map<string, boolean>();
      for (const index of cells.keys()) {
        const item = items[index];
        if (item && item.type !== "issue") indexRow(next, item, sessionListKey(item), true);
      }
      const exits = collectExits(next, true);
      return exits.length ? { previous, exits } : null;
    },
    resolveAnchorCorrection(
      offset: number,
      diff: number,
      android?: {
        header: number;
        rows: number;
        footer: number;
        paddingBottom: number;
        viewport: number;
      },
    ) {
      let start = offset;
      let target = offset + diff;
      if (android) {
        const { header, rows, footer, paddingBottom, viewport } = android;
        const end = Math.max(0, header + rows + footer + paddingBottom - viewport);
        // Android clamps the old offset first if the content shrinks. The native anchor
        // moves only the rest, but the animation must account for both changes.
        start = Math.min(offset, end);
        target = Math.min(end, Math.max(0, target));
      }
      if (target !== offset) {
        anchorCorrection += target - offset;
        changed = true;
      }
      return { target, shift: target - start };
    },
    isFading(item: SessionListItem | undefined) {
      return !!item && fading.size > 0 && findRow(fading, item) !== undefined;
    },
    registerExit(exit: SessionExit, reclaim: Reclaim) {
      const key = sessionListKey(exit.item);
      const copy = {
        exit,
        reclaim: (animate: boolean) => {
          unregister();
          return reclaim(animate);
        },
      };
      indexRow(fading, exit.item, key, copy);
      const unregister = () => {
        if (fading.get(key) === copy) fading.delete(key);
        if (key !== exit.item.key && fading.get(exit.item.key) === copy)
          fading.delete(exit.item.key);
      };
      return unregister;
    },
    register(
      index: number,
      top: number,
      setMotion: SetMotion,
      glide?: Cell["glide"],
      readSource?: Cell["readSource"],
    ) {
      changed = true;
      cells.set(index, { top, setMotion, glide, readSource });
      return () => {
        changed = true;
        cells.delete(index);
      };
    },
    commit(
      items: readonly SessionListItem[],
      enabled: boolean,
      view?: SessionListView,
      viewportBottom = Infinity,
    ): readonly SessionExit[] {
      const sameView = previousView === view;
      previousView = view;
      if (!changed && previous === items) return NO_EXITS;
      changed = false;
      const animate = enabled && sameView && previous !== undefined && previous !== items;
      const next = new Map<string, Place>();
      for (const [index, cell] of cells) {
        const { top, setMotion } = cell;
        const item = items[index];
        if (!item || item.type === "issue") continue;
        const key = sessionListKey(item);
        const from = findRow(places, item, key);
        // The scroll anchor moves the content by the opposite of the scroll correction.
        const place = { ...cell, item, top: top - anchorCorrection };
        indexRow(next, item, key, place);
        const copy = fading.size > 0 && !from ? findRow(fading, item, key) : undefined;
        // FlashList also mounts rows below the screen. A move can cross the edge in either direction.
        const inRange =
          top < viewportBottom ||
          (from && from.top + anchorCorrection < viewportBottom) ||
          from?.glide?.current;
        if (copy && !animate) {
          copy.reclaim(false);
          setMotion(null);
        } else if (copy) {
          startMotion(setMotion, {
            kind: "return",
            offset: copy.exit.top - top,
            translation: copy.exit.translation,
            lift: copy.exit.item.groupId !== item.groupId,
            ...copy.reclaim(true),
          });
        } else if (animate && inRange && !from) {
          startMotion(setMotion, { kind: "enter", delay: item.type === "entry" });
        } else if (animate && inRange && from && from.top !== place.top) {
          const active = from.glide?.current;
          startMotion(setMotion, {
            kind: "move",
            offset: from.top - place.top + (active?.offset ?? 0),
            translation: active?.translation,
            lift: from.item.groupId !== item.groupId,
          });
        } else if (from?.setMotion !== setMotion && animated.delete(setMotion)) {
          setMotion(null);
        }
      }
      const exits = animate ? collectExits(next, false) : NO_EXITS;
      previous = items;
      places = next;
      return exits;
    },
  };
}

export const SessionCells = createContext<ReturnType<typeof createSessionListTransitions> | null>(
  null,
);
