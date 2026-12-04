import {
  type ComponentRef,
  type PropsWithChildren,
  type ReactElement,
  type RefObject,
  useRef,
} from "react";
import { ScrollView, type StyleProp, TextInput, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";

type InputScrollProps = PropsWithChildren<{
  style?: StyleProp<ViewStyle>;
  scrollRef?: RefObject<ComponentRef<typeof ScrollView> | null>;
}>;

/** Lets controls above the editor scroll when the keyboard leaves a short viewport. */
export function KeyboardInputScroll({
  children,
  style,
  scrollRef,
}: InputScrollProps): ReactElement {
  const localRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const ref = scrollRef ?? localRef;
  const focusedField = useRef<ReturnType<typeof TextInput.State.currentlyFocusedInput>>(null);
  const viewportHeight = useRef(0);
  const scrollY = useRef(0);
  const revealFocusedField = () => {
    const field = focusedField.current;
    const scroll = ref.current;
    const content = scroll?.getInnerViewRef();
    if (!field || !scroll || !content || viewportHeight.current === 0) return;
    field.measureLayout(content, (_x, y, _width, fieldHeight) => {
      if (field !== focusedField.current) return;
      const bottom = y + fieldHeight;
      // A fitting field stays fully visible. A taller field keeps the visible part in place.
      const start = Math.min(y, bottom - viewportHeight.current);
      const end = Math.max(y, bottom - viewportHeight.current);
      const nextY = Math.max(0, Math.min(Math.max(scrollY.current, start), end));
      if (nextY !== scrollY.current) {
        scroll.scrollTo({ y: nextY, animated: false });
      }
    });
  };
  return (
    <ScrollView
      ref={ref}
      style={[styles.viewport, style]}
      keyboardShouldPersistTaps="handled"
      onLayout={(event) => {
        viewportHeight.current = event.nativeEvent.layout.height;
        revealFocusedField();
      }}
      onFocus={() => {
        focusedField.current = TextInput.State.currentlyFocusedInput();
        revealFocusedField();
      }}
      onBlur={() => {
        focusedField.current = null;
      }}
      onContentSizeChange={revealFocusedField}
      onScroll={(event) => {
        scrollY.current = event.nativeEvent.contentOffset.y;
      }}
      scrollEventThrottle={16}
    >
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  viewport: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
});
