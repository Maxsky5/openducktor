import {
  type ChatCitationSelector,
  createCitationSelector,
} from "@openducktor/frontend-core/citations/chat-citations";
import { type ReactElement, useCallback, useMemo, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  CITE_PAGE_CHANNEL,
  type CitePageInbound,
  type CitePageOutbound,
  MAX_CITE_TEXT_LENGTH,
} from "@/rich-content/isolated-page/cite-page-messages";
import { CITE_PAGE } from "@/rich-content/isolated-page/cite-page";
import {
  type IsolatedPageHandle,
  IsolatedPageView,
} from "@/rich-content/isolated-page/isolated-page-view";
import { MARKDOWN_BODY } from "@/rich-content/markdown/markdown-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { TextField } from "@/ui/fields";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Text } from "@/ui/text";
import type { CiteRequest } from "./cite-request";

/**
 * The Cite sheet of a reply or a plan. It shows the citation text in the Cite page, where the user
 * selects a passage with the native touch handles. Cite is on only for a selection with text
 * that is not whitespace. Cite adds the citation and closes the sheet.
 */
export function CiteSheet({
  request,
  onClose,
  onCite,
}: {
  /** The source and text to cite, or null while the sheet is closed. */
  request: CiteRequest | null;
  onClose: () => void;
  onCite: (request: CiteRequest, selector: ChatCitationSelector, comment: string) => void;
}): ReactElement {
  // The page reports the selection on each frame of a drag. The sheet keeps the range out of its
  // state, so a drag renders the sheet only when Comment turns on or off. Comment makes the
  // selector once, from the last range.
  const selection = useRef<{ request: CiteRequest; start: number; end: number } | null>(null);
  // The request whose selection has text that is not whitespace, or null.
  const [citable, setCitable] = useState<CiteRequest | null>(null);
  const select = (selected: CiteRequest, start: number, end: number): void => {
    selection.current = { request: selected, start, end };
    const next = /\S/.test(selected.text.slice(start, end)) ? selected : null;
    if (next !== citable) setCitable(next);
  };
  // The comment belongs to the request, so a new request starts with an empty field.
  const [comment, setComment] = useState<{ request: CiteRequest; text: string } | null>(null);
  const commentText = request !== null && comment?.request === request ? comment.text : "";
  const canCite = request !== null && citable === request;
  const what = citeSheetSubject(request);
  return (
    <InPlaceSheet
      visible={request !== null}
      title={`Comment on the ${what}`}
      onClose={onClose}
      scrolls={false}
      padded={false}
      closeControl={false}
      footer={
        <>
          <Button label="Cancel" variant="gray" fill onPress={onClose} />
          <Button
            label="Comment"
            icon="message-square-plus"
            fill
            disabled={!canCite}
            accessibilityHint={canCite ? undefined : "Select a passage first."}
            onPress={() => {
              const selected = selection.current;
              if (request === null || selected?.request !== request) return;
              const selector = createCitationSelector(request.text, selected.start, selected.end);
              if (selector !== null) onCite(request, selector, commentText.trim());
            }}
          />
        </>
      }
    >
      {request === null ? null : (
        <View style={styles.body}>
          <CiteSheetBody request={request} onSelect={(start, end) => select(request, start, end)} />
          <View style={styles.commentField}>
            <TextField
              label="Comment"
              optional
              multiline
              value={commentText}
              placeholder="What should the agent know about this passage?"
              onChangeText={(text) => setComment({ request, text })}
              style={styles.comment}
            />
          </View>
        </View>
      )}
    </InPlaceSheet>
  );
}

function CiteSheetBody({
  request,
  onSelect,
}: {
  request: CiteRequest;
  onSelect: (start: number, end: number) => void;
}): ReactElement {
  if (request.text.length <= MAX_CITE_TEXT_LENGTH) {
    return <CitePage request={request} onSelect={onSelect} />;
  }
  return (
    <View style={styles.failure}>
      <Callout
        tone="warning"
        title="This text is too long to cite here."
        message={`The app cites a text of up to ${MAX_CITE_TEXT_LENGTH.toLocaleString("en-US")} characters. Cite this passage on the desktop app.`}
      />
    </View>
  );
}

function CitePage({
  request,
  onSelect,
}: {
  request: CiteRequest;
  onSelect: (start: number, end: number) => void;
}): ReactElement {
  const theme = useAppTheme();
  const { fontScale } = useWindowDimensions();
  const pageRef = useRef<IsolatedPageHandle<CitePageInbound>>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Each restart mounts a new page, because the page of an ended process is gone.
  const [generation, setGeneration] = useState(0);
  const message = useMemo<CitePageInbound>(
    () => ({
      type: "cite_show",
      text: request.text,
      colors: {
        text: theme.desktop.foreground,
        selection: withAlpha(theme.colors.tint, 0.3),
      },
      fontSize: MARKDOWN_BODY.document.fontSize,
      lineHeight: MARKDOWN_BODY.document.lineHeight,
      // The message schema limits the scale to the range that a page can lay out.
      fontScale: Math.min(4, Math.max(0.5, fontScale)),
    }),
    [fontScale, request.text, theme],
  );
  const show = useCallback(() => pageRef.current?.post(message), [message]);
  const receive = useCallback(
    (outbound: CitePageOutbound) => {
      if (outbound.type === "cite_error") {
        setFailure(outbound.message);
        return;
      }
      onSelect(outbound.start, outbound.end);
    },
    [onSelect],
  );
  const restart = useCallback(() => setGeneration((current) => current + 1), []);
  return (
    <View style={styles.body}>
      <Text variant="footnote" tone="secondary" style={styles.hint}>
        Touch and hold the text to select a passage. Then add your comment.
      </Text>
      {failure === null ? (
        <IsolatedPageView
          key={generation}
          ref={pageRef}
          page={CITE_PAGE}
          channel={CITE_PAGE_CHANNEL}
          onReady={show}
          onMessage={receive}
          onFailure={setFailure}
          onRestart={restart}
          scrollEnabled
          style={styles.page}
        />
      ) : (
        <View style={styles.failure}>
          <Callout
            tone="warning"
            title="The text to cite did not show."
            message={failure}
            action={
              <Button
                label="Try Again"
                size="sm"
                variant="gray"
                onPress={() => {
                  setFailure(null);
                  restart();
                }}
              />
            }
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { flex: 1 },
  hint: { paddingHorizontal: theme.layout.screenPadding, paddingBottom: theme.space.sm },
  page: { flex: 1 },
  failure: { padding: theme.layout.screenPadding },
  commentField: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.desktop.border,
  },
  comment: { minHeight: 64, maxHeight: 120, textAlignVertical: "top" },
}));

/** What the sheet comments on: the agent message or the name of an artifact. */
const citeSheetSubject = (request: CiteRequest | null): string => {
  switch (request?.source.kind) {
    case "artifact":
      return request.source.name;
    default:
      return "agent message";
  }
};
