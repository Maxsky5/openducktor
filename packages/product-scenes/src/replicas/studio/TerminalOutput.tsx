// The xterm screen of a terminal whose output the visitor selects, from terminal-viewport.tsx: the
// lines, the prompt with the block cursor, the selection, and Add to chat at the top right, which
// shows while the terminal has a selection. The screen keeps its newest line at the bottom when the
// output is longer than the screen. terminal-output.ts moves it.
import { MessageSquarePlus } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "../ui/Button";
import "./BottomPanel.css";
import "./TerminalOutput.css";

/** The label of the action of a selection. */
export const ADD_TO_CHAT = "Add to chat";

/** The ANSI styles of a part of a line. */
type OutputTone = "dim" | "bold" | "red" | "green" | "yellow" | "cyan";
export type OutputLine = readonly { text: string; tones?: readonly OutputTone[] }[];

type TerminalOutputProps = {
  /** The scene hook of the terminal, which is the id of its tab. */
  id: string;
  lines: readonly OutputLine[];
  /** The prompt of the shell after the output. */
  prompt: string;
};

export function TerminalOutput({ id, lines, prompt }: TerminalOutputProps): ReactElement {
  return (
    <div className="bp-term to-term" data-term={id} data-tab-view={id}>
      <div className="to-rows" data-output-rows="">
        <i className="to-selection" hidden data-output-selection="" />
        {lines.map((line, index) => (
          // The lines of a terminal never change order, so the index is a stable key.
          <p className="bp-line" data-output-line={index + 1} key={index}>
            {line.map(({ text, tones = [] }, at) => (
              <span className={tones.join(" ")} key={at}>
                {text}
              </span>
            ))}
          </p>
        ))}
        <p className="bp-line" data-output-prompt="">
          {prompt}
          <span className="to-caret" data-blurred="" data-output-caret="" />
        </p>
      </div>
      <Button variant="outline" size="xs" className="to-add" hidden data-add-to-chat="">
        <MessageSquarePlus className="i14" />
        {ADD_TO_CHAT}
      </Button>
    </div>
  );
}
