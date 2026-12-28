// Text with inline code spans, which the text marks with backticks, as the compact Markdown of the
// app renders it. The transcripts, the task cards, and the review comments use it. In a transcript,
// the path of a file in backticks shows as a link to the file.
import type { ReactElement, ReactNode } from "react";
import { FileLink } from "../transcript/FileLink";

/** A relative path of a file, with a folder and an extension: RELATIVE_FILE of the app. */
const FILE_PATH = /^(?:[\w.-]+\/)+[\w.-]*\.(?=\d*[a-z])[a-z\d]{1,12}(?::[1-9]\d*(?::[1-9]\d*)?)?$/i;

type InlineCodeProps = {
  text: string;
  /** The path of a file is a link, as in a message of a transcript. */
  fileLinks?: boolean;
};

/** The parts of `text`: the text between backticks shows as code. */
export function InlineCode({ text, fileLinks = false }: InlineCodeProps): ReactNode {
  return text.split("`").map((part, index) => {
    if (index % 2 === 0) return part;
    // The parts of a split never change order, so the index is a stable key.
    if (fileLinks && FILE_PATH.test(part)) return <FileLink path={part} code key={index} />;
    return <code key={index}>{part}</code>;
  });
}

/** A paragraph of a transcript, with its inline code spans and its links to files. */
export function Paragraph({
  text,
  fileLinks = true,
  className,
}: InlineCodeProps & { className?: string }): ReactElement {
  return (
    <p className={className}>
      <InlineCode text={text} fileLinks={fileLinks} />
    </p>
  );
}
