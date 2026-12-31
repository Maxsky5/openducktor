import {
  MOTION_EASE_OUT_POINTS,
  SESSION_LIST_MOTION,
} from "@openducktor/theme/session-list-motion";
import { useFlashListContext } from "@shopify/flash-list";
import {
  type ComponentRef,
  type ReactElement,
  type Ref,
  use,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { findNodeHandle, Platform, View, type ViewProps, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  cubicBezier,
  Easing,
  makeMutable,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { RowPicture } from "../../../modules/openducktor-scroll";
import type { SessionListItem } from "./session-list-model";
import {
  SessionCells,
  type SessionCellMotion,
  type SessionExit,
  type SessionGlide,
  sessionListKey,
} from "./session-list-transitions";

const easing = Easing.bezier(...MOTION_EASE_OUT_POINTS);
const MOVE = { duration: SESSION_LIST_MOTION.move * 1000, easing };
const ENTER = {
  animationName: { from: { opacity: 0 } },
  animationTimingFunction: cubicBezier(...MOTION_EASE_OUT_POINTS),
  animationDuration: SESSION_LIST_MOTION.enter * 1000,
  animationFillMode: "backwards",
} as const;
// Removing an inline transform alone leaves the native view at its last translation.
const AT_REST = { transform: [{ translateY: 0 }] };
const ROW_ENTER = { ...ENTER, animationDelay: SESSION_LIST_MOTION.enterDelay * 1000 };

const EXIT = { duration: SESSION_LIST_MOTION.exit * 1000, easing };
const RESHOW = { duration: SESSION_LIST_MOTION.reshow * 1000, easing };

function ExitCopy({
  exit,
  pending,
  renderItem,
}: {
  exit: SessionExit;
  pending: boolean;
  renderItem: RenderExit;
}): ReactElement | null {
  const cells = use(SessionCells);
  // Only the preview still owns the original cell. Keep its picture through the committed fade.
  // react-doctor-disable-next-line react-doctor/no-derived-useState
  const [source] = useState(exit.source);
  // A returning cell takes over this value. It must outlive the copy that started the fade.
  const [opacity] = useState(() => makeMutable(1));
  const [removed, setRemoved] = useState(false);
  useLayoutEffect(() => {
    if (pending) return;
    if (exit.translation) cancelAnimation(exit.translation);
    opacity.set(withTiming(0, EXIT));
    const removeCopy = () => setRemoved(true);
    return cells?.registerExit(exit, (animate) => {
      if (animate) opacity.set(withTiming(1, RESHOW));
      else removeCopy();
      return { opacity, removeCopy };
    });
  }, [cells, exit, opacity, pending]);
  if (removed) return null;
  return (
    <Animated.View
      style={[
        styles.copy,
        {
          top: exit.top,
          opacity,
          transform: exit.translation ? [{ translateY: exit.translation }] : undefined,
        },
      ]}
    >
      {source && RowPicture ? (
        <RowPicture style={{ height: source.height }} sourceTag={source.tag} />
      ) : (
        renderItem({ item: exit.item, exiting: true })
      )}
    </Animated.View>
  );
}

type ExitBatch = { id: number; exits: readonly SessionExit[] };
type RenderExit = (info: { item: SessionExit["item"]; exiting: true }) => ReactElement;

/** All copies from a layout expire together. A returning cell removes only its own copy. */
function FadingRows({
  batch,
  pending,
  remove,
  renderItem,
}: {
  batch: ExitBatch;
  pending: boolean;
  remove: (batch: ExitBatch) => void;
  renderItem: RenderExit;
}): ReactElement {
  useLayoutEffect(() => {
    if (pending) return;
    const timer = setTimeout(() => remove(batch), EXIT.duration);
    return () => clearTimeout(timer);
  }, [batch, pending, remove]);
  return (
    <>
      {batch.exits.map((exit) => (
        <ExitCopy
          key={sessionListKey(exit.item)}
          exit={exit}
          pending={pending}
          renderItem={renderItem}
        />
      ))}
    </>
  );
}

/** The header ends at the origin of the cells. Copies here scroll behind them and take no input. */
export function SessionExits({
  ref,
  preview,
  renderItem,
}: {
  preview: readonly SessionExit[] | undefined;
  ref: Ref<(exits: readonly SessionExit[]) => void>;
  renderItem: RenderExit;
}): ReactElement | null {
  const [leaving, setLeaving] = useState<readonly ExitBatch[]>([]);
  const [consumed, setConsumed] = useState<readonly SessionExit[]>();
  // Keep the same native copies when measurement gives way to the committed fade.
  const id = (leaving.at(-1)?.id ?? 0) + 1;
  const pending = preview !== consumed ? preview : undefined;
  useImperativeHandle(
    ref,
    () => (committed) => {
      if (pending) setConsumed(pending);
      if (committed.length) setLeaving((current) => [...current, { id, exits: committed }]);
    },
    [id, pending],
  );
  const remove = useCallback((batch: ExitBatch) => {
    setLeaving((current) => current.filter((copy) => copy !== batch));
  }, []);
  if (!leaving.length && !pending) return null;
  const batches = pending ? [...leaving, { id, exits: pending }] : leaving;
  return (
    <View pointerEvents="none" aria-hidden style={styles.exits}>
      {batches.map((batch) => (
        <FadingRows
          key={batch.id}
          pending={batch.id === id}
          batch={batch}
          remove={remove}
          renderItem={renderItem}
        />
      ))}
    </View>
  );
}

/**
 * The plain offset cancels the FlashList layout change in the same frame. The translation
 * travels from zero to the opposite offset. A second move keeps the translation in flight
 * and changes only its destination, so it starts where the row is visible.
 */
export function SessionCell({
  index,
  style,
  children,
  ...props
}: ViewProps & { index: number; style: ViewStyle & { top: number } }): ReactElement {
  const cells = use(SessionCells);
  const list = useFlashListContext<SessionListItem>();
  // FlashList may mount the returning row for measurement before it commits its position.
  const [motion, setMotion] = useState<SessionCellMotion | null>(() =>
    cells?.isFading(list?.getRef()?.props.data?.[index]) ? { kind: "measuring" } : null,
  );
  const top = style.top;
  const active = useRef<SessionGlide | null>(null);
  const play = useCallback((next: SessionCellMotion | null) => {
    // Allocate on dispatch. A recycled cell can receive the same offset for a different row.
    if (
      (next?.kind === "move" || next?.kind === "return") &&
      !next.translation &&
      next.offset !== 0
    ) {
      setMotion({ ...next, translation: makeMutable(0) });
    } else {
      setMotion(next);
    }
  }, []);
  const content = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    const tag = RowPicture && findNodeHandle(content.current);
    // Read the measured height only on removal, before the next layout reassigns the index.
    const readSource =
      tag == null
        ? undefined
        : () => {
            const layout = list?.getRef()?.getLayout(index);
            return layout && { tag, height: layout.height };
          };
    return cells?.register(index, top, play, active, readSource);
  }, [cells, index, list, play, top]);
  const moving = motion?.kind === "move" || motion?.kind === "return";
  useLayoutEffect(() => {
    active.current =
      moving && motion.translation
        ? { offset: motion.offset, translation: motion.translation }
        : null;
    if (!motion) return;
    if (motion.kind === "measuring" || motion.kind === "return") {
      const frame = requestAnimationFrame(() => {
        // Remove the copy in the same frame that reveals the returning cell.
        if (motion.kind === "return") motion.removeCopy();
        setMotion((current) => {
          if (current !== motion) return current;
          if (motion.kind === "measuring") return null;
          return {
            kind: "move",
            offset: motion.offset,
            translation: motion.translation,
            lift: motion.lift,
            opacity: motion.opacity,
          };
        });
      });
      return () => cancelAnimationFrame(frame);
    }
    if (motion.kind === "move") motion.translation?.set(withTiming(-motion.offset, MOVE));
    const timer = setTimeout(
      () => setMotion((current) => (current === motion ? null : current)),
      MOVE.duration,
    );
    return () => clearTimeout(timer);
  }, [motion, moving]);

  const hidden = motion?.kind === "measuring" || motion?.kind === "return";
  const layer = hidden ? styles.hidden : moving && (motion.lift ? styles.lift : styles.cover);
  const fade = motion?.kind === "enter" && (motion.delay ? ROW_ENTER : ENTER);
  return (
    // Keep the native parent stable while FlashList recycles cells during a move.
    <View {...props} collapsable={false} style={layer ? [style, layer] : style}>
      <Animated.View
        ref={content}
        style={
          moving
            ? [
                styles.surface,
                {
                  top: motion.offset,
                  transform: motion.translation
                    ? [{ translateY: motion.translation }]
                    : AT_REST.transform,
                  opacity: motion.opacity,
                },
              ]
            : fade
              ? [AT_REST, fade]
              : AT_REST
        }
      >
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hidden: { opacity: 0 },
  exits: { position: "absolute", top: "100%", left: 0, right: 0 },
  copy: { position: "absolute", left: 0, right: 0 },
  surface: { backgroundColor: theme.desktop.sidebar },
  // On Android a zIndex change makes Fabric detach and reinsert sibling rows.
  cover: Platform.OS === "android" ? { elevation: 1 } : { zIndex: 1 },
  lift: Platform.OS === "android" ? { elevation: 2 } : { zIndex: 2 },
}));
