import type { BrowserViewInput } from "@openducktor/frontend-core/browser/browser-view";

type Send = (message: BrowserViewInput) => void;
export function bindPageInput(
  canvas: HTMLCanvasElement,
  keyboard: HTMLTextAreaElement,
  send: Send,
  mac: boolean,
  leave: () => void,
) {
  const lifetime = new AbortController();
  const options = { signal: lifetime.signal };
  const localMac = /Mac/.test(navigator.platform);
  const swap = mac !== localMac;
  const modifiers = (e: MouseEvent | KeyboardEvent) => {
    return {
      ctrl: swap ? e.metaKey : e.ctrlKey,
      meta: swap ? e.ctrlKey : e.metaKey,
      shift: e.shiftKey,
      alt: e.altKey,
    };
  };
  const position = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top, modifiers: modifiers(e) };
  };
  for (const name of ["mousedown", "mousemove", "mouseup"] as const) {
    canvas.addEventListener(
      name,
      (e) => {
        e.preventDefault();
        if (name === "mousedown") keyboard.focus({ preventScroll: true });
        send({
          type: "pointer",
          action: name === "mousemove" ? "move" : name === "mousedown" ? "down" : "up",
          ...position(e),
          button:
            name === "mousemove" && !e.buttons
              ? "none"
              : e.button === 1
                ? "middle"
                : e.button === 2
                  ? "right"
                  : "left",
          clickCount: e.detail,
        });
      },
      options,
    );
  }
  canvas.addEventListener("pointerdown", (e) => canvas.setPointerCapture(e.pointerId), options);
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), options);
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
      send({ type: "wheel", ...position(e), deltaX: e.deltaX * unit, deltaY: e.deltaY * unit });
    },
    { ...options, passive: false },
  );
  for (const name of ["keydown", "keyup"] as const) {
    keyboard.addEventListener(
      name,
      (e) => {
        e.stopPropagation();
        if (e.isComposing || e.key === "Process" || e.key === "Dead") return;
        if (e.key === "F6") {
          e.preventDefault();
          if (name === "keydown") leave();
          return;
        }
        // Let beforeinput commit AltGr text. Some layouts report only Ctrl+Alt.
        if (
          !localMac &&
          (e.getModifierState("AltGraph") || (e.ctrlKey && e.altKey)) &&
          Array.from(e.key).length === 1
        )
          return;
        const shortcut = e.metaKey || e.ctrlKey;
        if (shortcut && e.code === "KeyV") return;
        e.preventDefault();
        if (shortcut && (e.code === "KeyC" || e.code === "KeyX")) {
          if (name === "keydown") send({ type: "copy", cut: e.code === "KeyX" });
          return;
        }
        const text = e.key === "Enter" ? "\r" : e.key.length === 1 ? e.key : null;
        send({
          type: "key",
          action: name === "keydown" ? "down" : "up",
          key: e.key,
          code: e.code,
          repeat: e.repeat,
          modifiers: modifiers(e),
          text: !shortcut && name === "keydown" ? text : null,
        });
      },
      options,
    );
  }
  keyboard.addEventListener(
    "beforeinput",
    (e) => {
      // Text services can insert text without a keydown. Composition commits separately.
      if (e.inputType !== "insertText" || e.isComposing || !e.data) return;
      e.preventDefault();
      send({ type: "insert_text", text: e.data });
    },
    options,
  );
  keyboard.addEventListener(
    "paste",
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      send({ type: "insert_text", text: e.clipboardData?.getData("text/plain") ?? "" });
    },
    options,
  );
  keyboard.addEventListener(
    "compositionupdate",
    (e) =>
      send({
        type: "compose",
        text: e.data,
        selectionStart: e.data.length,
        selectionEnd: e.data.length,
      }),
    options,
  );
  keyboard.addEventListener(
    "compositionend",
    (e) => {
      send({ type: "insert_text", text: e.data });
      keyboard.value = "";
    },
    options,
  );
  return () => lifetime.abort();
}
