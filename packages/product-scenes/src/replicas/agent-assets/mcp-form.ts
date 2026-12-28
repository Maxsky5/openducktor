// The steps of the New MCP server dialog: it opens over the page, the visitor picks the transport
// and fills the fields, and the save closes it.
import { all, data, must } from "../../motion/dom";
import { designPixel, revealTween } from "../../motion/effects";
import type { Scene } from "../../motion/scene";
import { typeText } from "../../motion/text";
import { modal } from "../studio/modal";

/** The fields of the form that a scene types into. */
const FORM_FIELDS = ["name", "url"] as const;
type FormField = (typeof FORM_FIELDS)[number];
type Transport = "stdio" | "remote";

/** Seconds of the scroll that shows a field, and the room under the field in design pixels. */
const SCROLL = 0.35;
const SCROLL_MARGIN = 16;

type McpFormSteps = {
  /** Build time: the dialog is closed, and its form is empty, with a local command. */
  reset: () => void;
  open: (at: number) => void;
  field: (name: FormField) => HTMLElement;
  /** Scrolls the form until the field shows. A tall dialog shows it already. */
  reveal: (name: FormField, at: number) => void;
  /** Focuses the field at `at` and types `text` from `at`. Returns the end time. */
  type: (name: FormField, text: string, at: number, charsPerSecond: number) => number;
  transport: (value: Transport) => HTMLElement;
  setTransport: (value: Transport, at: number) => void;
  submit: () => HTMLElement;
  /** The form saves from `at` to `end`, then the dialog closes. */
  save: (at: number, end: number) => void;
};

/** The New MCP server dialog over the window `root`. */
export function mcpForm(scene: Scene, root: HTMLElement): McpFormSteps {
  const overlay = must(root, "[data-mcp-form]");
  const dialog = modal(scene, root, overlay);
  const fields = must(overlay, "[data-mcp-fields]");
  const submit = must(overlay, "[data-mcp-submit]");
  const field = (name: FormField): HTMLElement => must(overlay, `[data-mcp-${name}]`);
  const choice = (value: Transport): HTMLElement => must(overlay, `[data-mcp-choice="${value}"]`);

  const showTransport = (value: Transport): void => {
    for (const option of ["stdio", "remote"] as const)
      choice(option).toggleAttribute("data-checked", option === value);
    for (const part of all(fields, "[data-mcp-transport]"))
      part.hidden = data(part, "mcpTransport") !== value;
  };
  const blur = (): void => {
    for (const name of FORM_FIELDS) {
      const input = field(name);
      input.removeAttribute("data-focused");
      must(input, "[data-typed]").removeAttribute("data-typing");
    }
  };

  return {
    reset: () => {
      overlay.hidden = true;
      showTransport("stdio");
    },
    open: dialog.open,
    field,
    reveal: (name, at) =>
      scene.at(at, () => {
        const margin = SCROLL_MARGIN * designPixel(fields);
        const scroll = revealTween(fields, field(name), margin, SCROLL);
        if (scroll) scene.run(scroll);
      }),
    type: (name, text, at, charsPerSecond) => {
      const input = field(name);
      const typed = must(input, "[data-typed]");
      scene.at(at, () => {
        blur();
        input.toggleAttribute("data-focused", true);
        typed.toggleAttribute("data-typing", true);
      });
      return typeText(scene, typed, text, at + 0.15, {
        charsPerSecond,
        onText: (shown) => input.toggleAttribute("data-filled", shown !== ""),
      });
    },
    transport: choice,
    setTransport: (value, at) =>
      scene.at(at, () => {
        blur();
        showTransport(value);
      }),
    submit: () => submit,
    save: (at, end) => {
      scene.at(at, () => {
        blur();
        dialog.box.toggleAttribute("data-saving", true);
        submit.toggleAttribute("data-busy", true);
        submit.toggleAttribute("data-disabled", true);
      });
      dialog.close(end);
    },
  };
}
