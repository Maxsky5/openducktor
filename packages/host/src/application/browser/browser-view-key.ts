import type { BrowserViewClientMessage } from "@openducktor/contracts";

type KeyMessage = Extract<BrowserViewClientMessage, { type: "key" }>;

const keys = new Map(
  Object.entries({
    Enter: 13,
    Tab: 9,
    Backspace: 8,
    Delete: 46,
    Escape: 27,
    ArrowLeft: 37,
    ArrowRight: 39,
    ArrowUp: 38,
    ArrowDown: 40,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    Space: 32,
  }),
);
export const modifierMask = ({ alt, ctrl, meta, shift }: KeyMessage["modifiers"]) =>
  Number(alt) + 2 * Number(ctrl) + 4 * Number(meta) + 8 * Number(shift);

const macMovement = new Map([
  ["ArrowUp", "moveToBeginningOfDocument"],
  ["ArrowDown", "moveToEndOfDocument"],
  ["ArrowLeft", "moveToLeftEndOfLine"],
  ["ArrowRight", "moveToRightEndOfLine"],
]);

// CDP bypasses the macOS key bindings. Clipboard operations use the viewer protocol.
function macCommand({ action, code, modifiers }: KeyMessage) {
  const { meta, shift, ctrl, alt } = modifiers;
  if (action !== "down" || !meta || ctrl || alt) return;
  if (code === "KeyA" && !shift) return "selectAll";
  if (code === "KeyZ") return shift ? "redo" : "undo";
  if (code === "Backspace") return "deleteToBeginningOfLine";
  const move = macMovement.get(code);
  if (move) return shift ? move + "AndModifySelection" : move;
}

export function browserKeyEvent(message: KeyMessage) {
  const command = process.platform === "darwin" ? macCommand(message) : undefined;
  return {
    type: message.action === "down" ? (message.text ? "keyDown" : "rawKeyDown") : "keyUp",
    key: message.key,
    code: message.code,
    windowsVirtualKeyCode:
      keys.get(message.code) ??
      (message.key.length === 1 ? message.key.toUpperCase().charCodeAt(0) : 0),
    text: message.text ?? "",
    autoRepeat: message.repeat,
    modifiers: modifierMask(message.modifiers),
    ...(command && { commands: [command] }),
  };
}
