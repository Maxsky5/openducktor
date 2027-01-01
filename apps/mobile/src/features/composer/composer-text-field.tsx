import { needsSpaceAfterReference } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { MODEL_UNAVAILABLE_GUIDANCE } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import { Text as AppText } from "@/ui/text";
import { SessionChipRuntimeIcon } from "@/features/session/reference-chip";
import {
  modelMentionStyle,
  MODEL_MENTION_SIZE,
} from "@/features/session/model-mention-presentation";
import {
  type ComponentRef,
  memo,
  type ReactElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, Pressable, Text, TextInput, type TextLayoutEvent, View } from "react-native";
import Animated, {
  Easing,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { SessionRoleGlyph } from "@/features/session/session-role-glyph";
import {
  referenceChipColors,
  referenceChipIcon,
  unavailableChipColors,
} from "@/features/session/reference-chip-paint";
import { useAppTheme } from "@/theme/app-theme-context";
import { focusWithKeyboard } from "@/ui/focus-with-keyboard";
import { useKeepsKeyboardOnHandover } from "./composer-focus-handover";
import { useCompactHeight, useFontScale } from "@/ui/window-metrics";
import { EASE_IN_OUT_POINTS, motion, sansWeight } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import {
  CHIP_MARGIN_END,
  CHIP_MARGIN_START,
  CHIP_PAD,
  type ComposerLayout,
  type ComposerSpan,
} from "./composer-text";
import type { ComposerSelectionRequest } from "./use-composer-draft-editor";

/** A key hint after the placeholder, as the desktop Tab hint. A tap on its pill runs `onPress`. */
export type PlaceholderKey = { label: string; accessibilityLabel: string; onPress: () => void };

export type ComposerTextFieldProps = {
  layout: ComposerLayout;
  editable: boolean;
  placeholder: string;
  /** A key hint that the empty field draws after its placeholder, or null. */
  placeholderKey?: PlaceholderKey | null | undefined;
  accessibilityLabel: string;
  /** What a screen reader reads after the label: the placeholder when omitted, nothing for null. */
  accessibilityHint?: string | null | undefined;
  /** The shortest the field is, 44 by default. */
  minHeight?: number | undefined;
  /** The tallest the field grows before it scrolls. */
  maxHeight: number;
  selectionRequest: ComposerSelectionRequest | null;
  onChangeText: (text: string) => void;
  onSelectionChange: (start: number, end: number) => void;
  onFocusChange: (focused: boolean) => void;
  /** Focuses the field and opens the keyboard when it mounts. */
  autoFocus?: boolean | undefined;
};

/** The input on the UI thread, so its scroll offset moves the chip pills in the same frame. */
const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

type ChipSpan = Extract<ComposerSpan, { kind: "chip" }>;
type TextLayoutLine = TextLayoutEvent["nativeEvent"]["lines"][number];

/**
 * The desktop chip: a capsule 24 high with a 1-point border, 10 points of padding, and a 14-point
 * icon before a 12-point medium label.
 */
const PILL_HEIGHT = 24;
const PILL_PADDING = 10;
const PILL_ICON_SIZE = 14;
const INPUT_FONT_SIZE = 16;
const INPUT_PADDING_VERTICAL = 10;
/** The start margin is a no-break space, 0.255 em wide: 2 points, as the desktop `mx-0.5`. */
const MARGIN_START_FONT_SIZE = 8;
/** Half the cap height of Space Grotesk, in em. */
const LABEL_MIDDLE_ABOVE_BASELINE = 4.5 / 12;
const PILL_FONT_SIZE = 12;
/** The key pill of a placeholder hint, as the desktop `Kbd`: 20 high, an en space after the text. */
const KEY_HEIGHT = 20;
const KEY_MARGIN_START = "\u2002";
/** A small top slop, so a tap on the line above the pill still only focuses the field. */
const KEY_HIT_SLOP = { top: 4, bottom: 8, left: 8, right: 8 };

/**
 * The editable draft as one native multiline input, as the desktop editor: text and chips flow on
 * the same lines. The field draws a runtime icon beside a model and a pill under other references.
 * Backspace removes the whole reference.
 */
export function ComposerTextField({
  layout,
  editable,
  placeholder,
  placeholderKey = null,
  accessibilityLabel,
  accessibilityHint,
  minHeight = 44,
  maxHeight,
  selectionRequest,
  onChangeText,
  onSelectionChange,
  onFocusChange,
  autoFocus = false,
}: ComposerTextFieldProps): ReactElement {
  const theme = useAppTheme();
  const compact = useCompactHeight();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const selection = useRef({ start: 0, end: 0 });
  useKeepsKeyboardOnHandover(input);
  useEffect(() => {
    if (autoFocus) focusWithKeyboard(input.current);
  }, [autoFocus]);
  const scrollY = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.set(event.contentOffset.y);
  });
  const hasChips = layout.spans.some((span) => span.kind === "chip" && span.text.length > 0);
  const empty = layout.text.length === 0;
  // A low window bounds the field, so a long placeholder must not set its minimum height.
  const placeholderHeight = usePlaceholderHeight(empty && !compact, layout.text);
  const keyHint = empty ? placeholderKey : null;
  const keyHeight = useKeyHintHeight(placeholder, keyHint !== null && !compact);
  // An empty field is at least as tall as its placeholder (see `PlaceholderCopy`), and as its
  // key hint, which can wrap to one more line.
  const fieldMinHeight = fieldMinHeightOf(
    { minHeight, maxHeight },
    Math.max(placeholderHeight.value ?? 0, keyHeight.value ?? 0),
  );

  const { minHeightStyle, settle } = useMinHeightMotion(fieldMinHeight);

  // A chip edit or a replaced draft changes the text, so the caret goes where the edit names.
  useEffect(() => {
    if (!selectionRequest) return;
    if (selectionRequest.focus) focusWithKeyboard(input.current);
    const { position } = selectionRequest;
    selection.current = { start: position, end: position };
    // Android preserves the distance from the end when it replaces the attributed text.
    // Move the caret after that replacement, or removing a chip can send it to the start.
    if (Platform.OS === "android" && hasChips) {
      const frame = requestAnimationFrame(() => input.current?.setSelection(position, position));
      return () => cancelAnimationFrame(frame);
    }
    input.current?.setSelection(position, position);
  }, [hasChips, selectionRequest]);

  return (
    <View style={styles.field}>
      <View style={styles.textArea}>
        {hasChips ? <ChipPills layout={layout} scrollY={scrollY} /> : null}
        {placeholderHeight.measure ? (
          <PlaceholderCopy
            placeholder={placeholder}
            onHeight={(height) => {
              // A placeholder that fits in the minimum height changes nothing.
              const fits = fieldMinHeightOf({ minHeight, maxHeight }, height) === minHeight;
              if (fits && placeholderHeight.value === null) {
                settle();
                return;
              }
              placeholderHeight.set({ text: placeholder, height });
            }}
          />
        ) : null}
        <AnimatedTextInput
          ref={input}
          editable={editable}
          value={hasChips ? undefined : layout.text}
          multiline
          disableFullscreenUI
          submitBehavior="newline"
          textAlignVertical="top"
          // The pill copies break lines the same way, so each pill stays on its chip.
          textBreakStrategy="simple"
          autoCorrect
          // The key hint draws the placeholder with its pill. The input does not get it, because the
          // native view would take the height of a long one at once, before the height can move.
          placeholder={placeholderKey ? "" : placeholder}
          placeholderTextColor={theme.desktop.mutedForeground}
          selectionColor={theme.colors.selection}
          selectionHandleColor={theme.colors.tint}
          cursorColor={theme.colors.tint}
          accessibilityLabel={accessibilityLabel}
          accessibilityHint={
            accessibilityHint === undefined ? placeholder : (accessibilityHint ?? undefined)
          }
          style={[styles.input, styles.text, { maxHeight }, minHeightStyle]}
          onChangeText={onChangeText}
          onSelectionChange={(event) => {
            const { start, end } = event.nativeEvent.selection;
            selection.current = { start, end };
            onSelectionChange(start, end);
          }}
          onLayout={() => {
            if (Platform.OS === "ios" && input.current?.isFocused()) {
              const { start, end } = selection.current;
              input.current.setSelection(start, end);
            }
          }}
          onScroll={onScroll}
          onFocus={() => onFocusChange(true)}
          onBlur={() => onFocusChange(false)}
        >
          {hasChips ? <DraftText spans={layout.spans} visible /> : null}
        </AnimatedTextInput>
        {keyHint ? (
          <PlaceholderKeyHint placeholder={placeholder} hint={keyHint} onHeight={keyHeight.set} />
        ) : null}
      </View>
      {layout.spans.some(
        (span) => span.kind === "chip" && span.chip === "model" && span.unavailable,
      ) ? (
        <AppText
          accessibilityLiveRegion="polite"
          variant="footnote"
          tone="amber"
          style={styles.guidance}
        >
          {MODEL_UNAVAILABLE_GUIDANCE}
        </AppText>
      ) : null}
    </View>
  );
}

/**
 * Starts gently. Reanimated shows no frame while React commits the new placeholder, and with a fast
 * start the field would do most of its way in the first frame after that.
 */
const HEIGHT_MOTION = { duration: motion.base, easing: Easing.bezier(...EASE_IN_OUT_POINTS) };

/**
 * The minimum height of the field. It changes smoothly after the field showed, as when a suggested
 * prompt comes, or leaves for the first letter. It changes on the UI thread, and the transcript
 * above follows through the native layout. Typed lines are taller than the minimum, so they change
 * the height at once.
 */
const useMinHeightMotion = (target: number) => {
  const reducedMotion = useReducedMotion();
  const height = useSharedValue(target);
  // The first measured placeholder sets the height at once, so a composer opens at rest.
  const settled = useRef(false);
  const shown = useRef(target);
  useLayoutEffect(() => {
    if (shown.current === target) return;
    shown.current = target;
    height.set(settled.current && !reducedMotion ? withTiming(target, HEIGHT_MOTION) : target);
    settled.current = true;
  }, [height, reducedMotion, target]);
  const minHeightStyle = useAnimatedStyle(() => ({ minHeight: height.get() }));
  const settle = () => {
    settled.current = true;
  };
  return { minHeightStyle, settle };
};

/**
 * The empty field's measured placeholder height, or null. Native inputs can keep a one-line
 * allocation after clearing a draft or changing text size, which clips a multiline placeholder.
 * An accepted prediction replaces the text during a native text change, and Android then keeps
 * the height of that change. The draft is the measured placeholder then, so it keeps its height.
 */
const usePlaceholderHeight = (measure: boolean, text: string) => {
  const [measured, setMeasured] = useState<{ text: string; height: number } | null>(null);
  const keepsHeight =
    measured !== null && (measure || (measured.text.length > 0 && text === measured.text));
  return { measure, value: keepsHeight ? measured.height : null, set: setMeasured };
};

/** The measured height of the key hint of this placeholder while it counts, or null. */
const useKeyHintHeight = (placeholder: string, counts: boolean) => {
  const [measured, setMeasured] = useState<{ text: string; height: number } | null>(null);
  return {
    value: counts && measured?.text === placeholder ? measured.height : null,
    set: (height: number) => setMeasured({ text: placeholder, height }),
  };
};

/** The least height of the field: its own minimum, or its content and padding up to its maximum. */
const fieldMinHeightOf = (
  bounds: { minHeight: number; maxHeight: number },
  contentHeight: number,
): number =>
  contentHeight === 0
    ? bounds.minHeight
    : Math.min(
        bounds.maxHeight,
        Math.max(bounds.minHeight, contentHeight + 2 * INPUT_PADDING_VERTICAL),
      );

/** A copy of the placeholder that draws nothing and reports the height of its lines. */
function PlaceholderCopy({
  placeholder,
  onHeight,
}: {
  placeholder: string;
  onHeight: (height: number) => void;
}): ReactElement {
  const fontScale = useFontScale();
  return (
    <Text
      key={Platform.OS === "ios" ? fontScale : undefined}
      style={[styles.text, styles.copy, styles.copyWidth]}
      textBreakStrategy="simple"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
    >
      {placeholder}
    </Text>
  );
}

/**
 * The placeholder with a key pill after its last word, as the desktop prediction with its Tab
 * hint. The text lets touches through to the input, so a tap or a long press there works as on
 * an empty field. Only the pill takes a tap. It sits under the key label, at the end of the last
 * line of the text, as `ChipPill` does for a chip.
 */
function PlaceholderKeyHint({
  placeholder,
  hint,
  onHeight,
}: {
  placeholder: string;
  hint: PlaceholderKey;
  onHeight: (height: number) => void;
}): ReactElement {
  const fontScale = useFontScale();
  const [line, setLine] = useState<TextLayoutLine | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const height = KEY_HEIGHT * fontScale;
  const keyLabel = (
    <Text style={styles.keyLabel}>
      {CHIP_PAD}
      {hint.label}
      {CHIP_PAD}
    </Text>
  );
  return (
    <View style={styles.keyLayer} pointerEvents="box-none">
      {line && width !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={hint.accessibilityLabel}
          hitSlop={KEY_HIT_SLOP}
          onPress={hint.onPress}
          style={[
            styles.key,
            {
              left: line.x + line.width - width,
              top: pillTop(line, height, fontScale, PILL_FONT_SIZE),
              width,
              height,
            },
          ]}
        />
      ) : null}
      <View
        style={styles.keyLayer}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text
          style={[styles.text, styles.copy, styles.copyWidth, styles.keyText]}
          textBreakStrategy="simple"
          onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
          onTextLayout={(event) => setLine(event.nativeEvent.lines.at(-1) ?? null)}
        >
          {placeholder}
          {KEY_MARGIN_START}
          {keyLabel}
        </Text>
        <Text
          style={[styles.text, styles.copy]}
          numberOfLines={1}
          onTextLayout={(event) => setWidth(event.nativeEvent.lines[0]?.width ?? null)}
        >
          {keyLabel}
        </Text>
      </View>
    </View>
  );
}

/** The text runs and chips of a draft. A copy for measuring draws its chips with no color. */
function DraftText({ spans, visible }: { spans: ComposerSpan[]; visible: boolean }): ReactElement {
  return (
    <>
      {spans.map((span, index) => {
        if (span.text.length === 0) return null;
        if (span.kind === "text") return <Text key={span.segmentId}>{span.text}</Text>;
        const next = spans[index + 1];
        const close =
          next?.kind === "text" && next.text.length > 0 && !needsSpaceAfterReference(next.text);
        return (
          <Text key={span.segmentId}>
            <Text style={styles.marginStart}>{CHIP_MARGIN_START}</Text>
            <ChipLabel span={span} visible={visible} />
            {span.chip === "model" ? (
              <Text style={close ? styles.tightMargin : styles.marginStart}>{CHIP_MARGIN_END}</Text>
            ) : (
              CHIP_MARGIN_END
            )}
          </Text>
        );
      })}
    </>
  );
}

/** The colors of a chip pill: muted for a session that is not available. */
const chipColors = (theme: ReturnType<typeof useAppTheme>, chip: ChipSpan) =>
  chip.chip === "model"
    ? null
    : chip.unavailable
      ? unavailableChipColors(theme)
      : referenceChipColors(theme, chip.chip);

function ChipLabel({ span, visible }: { span: ChipSpan; visible: boolean }): ReactElement {
  const theme = useAppTheme();
  const model = span.chip === "model";
  const labelStyle = model
    ? modelMentionStyle(theme, span.unavailable)
    : [styles.chipText, visible && { color: chipColors(theme, span)?.color }];
  return (
    <Text>
      {span.padStart}
      <Text style={labelStyle}>{span.label}</Text>
      {!model && CHIP_PAD}
    </Text>
  );
}

/**
 * The pills under the input. The pill of a chip ends where a copy of the input text up to the
 * end of the chip ends, on the last line of that copy, and it is as wide as the chip alone.
 * For a model, measure only the first word so its icon stays at the start of a wrapped name.
 * The pills follow the scroll of the input on the UI thread, so a scroll renders nothing.
 */
function ChipPills({
  layout,
  scrollY,
}: {
  layout: ComposerLayout;
  scrollY: SharedValue<number>;
}): ReactElement {
  // The text before each chip stays the same object until the draft changes, so a pill and its
  // measuring copies render again only for a new draft.
  const pills = useMemo(
    () =>
      layout.spans.flatMap((span, index) =>
        span.kind === "chip" ? [{ chip: span, before: layout.spans.slice(0, index) }] : [],
      ),
    [layout.spans],
  );
  const follow = useAnimatedStyle(() => ({ transform: [{ translateY: -scrollY.get() }] }));
  return (
    <View
      style={styles.pills}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[styles.pillsContent, follow]}>
        {pills.map(({ chip, before }) => (
          <ChipPill key={chip.segmentId} chip={chip} before={before} />
        ))}
      </Animated.View>
    </View>
  );
}

function ComposerReferenceIcon({
  chip,
  fontScale,
  color,
}: {
  chip: ChipSpan;
  fontScale: number;
  color: string | undefined;
}) {
  if (chip.runtime) {
    const size = chip.chip === "model" ? MODEL_MENTION_SIZE : PILL_ICON_SIZE;
    return <SessionChipRuntimeIcon runtime={chip.runtime} size={Math.round(size * fontScale)} />;
  }
  if (!color) return null;
  const size = PILL_ICON_SIZE * fontScale;
  if (chip.chip === "session_task") {
    return <SessionRoleGlyph role={chip.sessionRole} size={size} color={color} />;
  }
  const icon = referenceChipIcon(chip.chip, chip.fileKind);
  return icon ? <Icon name={icon} size={size} colorValue={color} /> : null;
}

/** The top of a pill that centers on a label of `fontSize` on the given line of the input text. */
const pillTop = (
  line: TextLayoutLine,
  height: number,
  fontScale: number,
  fontSize: number,
): number =>
  INPUT_PADDING_VERTICAL +
  line.y +
  line.ascender -
  fontSize * LABEL_MIDDLE_ABOVE_BASELINE * fontScale -
  height / 2;

type PillPlace = { line: TextLayoutLine | null; width: number | null };

const ChipPill = memo(function ChipPill({
  chip,
  before,
}: {
  chip: ChipSpan;
  before: ComposerSpan[];
}): ReactElement {
  const theme = useAppTheme();
  const fontScale = useFontScale();
  const [place, setPlace] = useState<PillPlace>({ line: null, width: null });
  const colors = chipColors(theme, chip);
  const model = chip.chip === "model";
  const firstSpace = model ? chip.label.indexOf(" ") : -1;
  const measured = firstSpace < 0 ? chip : { ...chip, label: chip.label.slice(0, firstSpace) };
  const height = PILL_HEIGHT * fontScale;
  const { line, width } = place;
  return (
    <>
      <Text
        style={[styles.text, styles.copy, styles.copyWidth]}
        textBreakStrategy="simple"
        onTextLayout={(event) => {
          const last = event.nativeEvent.lines.at(-1) ?? null;
          setPlace((current) => ({ ...current, line: last }));
        }}
      >
        <DraftText spans={before} visible={false} />
        <Text style={styles.marginStart}>{CHIP_MARGIN_START}</Text>
        <ChipLabel span={measured} visible={false} />
      </Text>
      <Text
        style={[styles.text, styles.copy]}
        numberOfLines={1}
        onTextLayout={(event) => {
          const alone = event.nativeEvent.lines[0]?.width ?? null;
          setPlace((current) => ({ ...current, width: alone }));
        }}
      >
        <ChipLabel span={measured} visible={false} />
      </Text>
      {line && width !== null ? (
        <View
          style={[
            model ? styles.modelIcon : styles.pill,
            {
              left: line.x + line.width - width,
              top: pillTop(line, height, fontScale, model ? MODEL_MENTION_SIZE : PILL_FONT_SIZE),
              width,
              height,
            },
            colors && {
              paddingLeft: PILL_PADDING * fontScale - 1,
              backgroundColor: colors.backgroundColor,
              borderColor: colors.borderColor,
            },
          ]}
        >
          <ComposerReferenceIcon chip={chip} fontScale={fontScale} color={colors?.color} />
        </View>
      ) : null}
    </>
  );
});

const styles = StyleSheet.create((theme) => ({
  field: { flexShrink: 1, minHeight: 0 },
  // Give the input and measuring text one width. Android rounds native padding and absolute insets differently.
  textArea: { flexShrink: 1, minHeight: 0, marginHorizontal: theme.space.md },
  guidance: { paddingHorizontal: theme.space.md, paddingBottom: theme.space.xs },
  // The desktop editor: `min-h-11 px-3 py-2.5`, 15 points on a 24-point line; the phone uses one
  // step more. A multiline input with a line height moves its caret on iOS, so the input takes
  // only the size.
  input: {
    flexShrink: 1,
    paddingHorizontal: 0,
    paddingVertical: INPUT_PADDING_VERTICAL,
  },
  text: {
    fontFamily: theme.type.body.fontFamily,
    fontSize: INPUT_FONT_SIZE,
    letterSpacing: theme.type.body.letterSpacing,
    color: theme.desktop.foreground,
  },
  marginStart: { fontSize: MARGIN_START_FONT_SIZE },
  // Keep the text stable between native keystrokes, including before punctuation.
  tightMargin: { fontSize: 1 },
  chipText: { ...sansWeight("medium"), fontSize: PILL_FONT_SIZE },
  modelIcon: { position: "absolute", justifyContent: "center" },
  pills: { ...StyleSheet.absoluteFillObject, overflow: "hidden" },
  pillsContent: { ...StyleSheet.absoluteFillObject },
  // The copies draw nothing and take no room. Each lays out from the start of the text area of
  // the input.
  copy: {
    position: "absolute",
    top: INPUT_PADDING_VERTICAL,
    left: 0,
    opacity: 0,
  },
  copyWidth: { right: 0 },
  keyLayer: { ...StyleSheet.absoluteFillObject, overflow: "hidden" },
  keyText: { opacity: 1, color: theme.desktop.mutedForeground },
  keyLabel: { ...sansWeight("medium"), fontSize: PILL_FONT_SIZE },
  key: {
    position: "absolute",
    borderWidth: 1,
    borderRadius: theme.radius.xs,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.muted,
  },
  pill: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: theme.radius.pill,
  },
}));
