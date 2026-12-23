import { describe, expect, test } from "bun:test";
import {
  clearSyncedEmitted,
  createUncontrolledTextSync,
  isExternalTextUpdate,
  recordNativeTextChange,
} from "./uncontrolled-text-sync";

describe("uncontrolled text sync", () => {
  test("ignores prop echoes from normal typing and newlines", () => {
    const sync = createUncontrolledTextSync("Line 1");
    recordNativeTextChange(sync, "Line 1\n");
    expect(isExternalTextUpdate(sync, "Line 1\n")).toBe(false);

    recordNativeTextChange(sync, "Line 1\nLine 2");
    expect(isExternalTextUpdate(sync, "Line 1\nLine 2")).toBe(false);
    // Unrelated re-renders with the same value do not resync.
    expect(isExternalTextUpdate(sync, "Line 1\nLine 2")).toBe(false);
  });

  test("does not clobber fast keystrokes when React commits catch up in batches", () => {
    const sync = createUncontrolledTextSync("a");
    recordNativeTextChange(sync, "ab");
    recordNativeTextChange(sync, "abc");
    recordNativeTextChange(sync, "abc\n");

    // React skips intermediate state and commits the latest typed value directly.
    expect(isExternalTextUpdate(sync, "abc\n")).toBe(false);

    // Or commits an earlier queued edit before catching up to the latest edit.
    recordNativeTextChange(sync, "abc\nd");
    recordNativeTextChange(sync, "abc\nde");
    expect(isExternalTextUpdate(sync, "abc\nd")).toBe(false);
    expect(isExternalTextUpdate(sync, "abc\nde")).toBe(false);
  });

  test("detects external updates such as Revert or image insertion", () => {
    const sync = createUncontrolledTextSync("Initial");
    recordNativeTextChange(sync, "Initial\nedited");
    expect(isExternalTextUpdate(sync, "Initial\nedited")).toBe(false);

    // Image insertion arrives without a native onChangeText.
    expect(isExternalTextUpdate(sync, "Initial\n![shot](odt-asset:1)\nedited")).toBe(true);
    // Revert replaces the text back to the saved version.
    expect(isExternalTextUpdate(sync, "Initial")).toBe(true);
  });

  test("detects reverting to an earlier typed string after blur clears synced history", () => {
    const sync = createUncontrolledTextSync("");
    recordNativeTextChange(sync, "draft");
    expect(clearSyncedEmitted(sync)).toBe(false);
    recordNativeTextChange(sync, "");
    expect(clearSyncedEmitted(sync)).toBe(true);

    expect(isExternalTextUpdate(sync, "draft")).toBe(true);
  });

  test("detects Revert without blur after a batched round-trip back to the current prop", () => {
    const sync = createUncontrolledTextSync("ab");
    recordNativeTextChange(sync, "a");
    expect(isExternalTextUpdate(sync, "a")).toBe(false);

    // User types "b" and deletes it within one React batch; React bails out on "a".
    recordNativeTextChange(sync, "ab");
    recordNativeTextChange(sync, "a");

    // Tapping Revert while still focused must still resync to "ab".
    expect(isExternalTextUpdate(sync, "ab")).toBe(true);
  });

  test("prunes superseded intermediate values when a batched edit repeats an earlier text", () => {
    const sync = createUncontrolledTextSync("x");
    recordNativeTextChange(sync, "a");
    recordNativeTextChange(sync, "ab");
    recordNativeTextChange(sync, "a");
    expect(isExternalTextUpdate(sync, "a")).toBe(false);

    // Reverting to "ab" afterward must not match the obsolete batched intermediate entry.
    expect(isExternalTextUpdate(sync, "ab")).toBe(true);
  });
});
