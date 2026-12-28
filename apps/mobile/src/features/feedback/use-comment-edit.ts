import { useState } from "react";

/**
 * The text of a comment while the reader edits it in a sheet, or null while the sheet only shows
 * the comment. One sheet serves each comment in turn, so a sheet that closes in any way drops the
 * text.
 */
export function useCommentEdit(visible: boolean) {
  const [text, setText] = useState<string | null>(null);
  // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change
  if (!visible && text !== null) setText(null);
  return [text, setText] as const;
}
