import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import { useActionIntent } from "./use-action-intent";

function Action({ onIntent }: { onIntent: () => void }): ReactElement {
  return <button {...useActionIntent(onIntent)}>Delete</button>;
}

/** cmdk sets its own pointer handlers on an item. */
function MenuAction({ onIntent }: { onIntent: () => void }): ReactElement {
  return (
    <Command>
      <CommandList>
        <CommandItem>Close</CommandItem>
        <CommandItem {...useActionIntent(onIntent)}>Delete</CommandItem>
      </CommandList>
    </Command>
  );
}

const setup = () => {
  const onIntent = mock(() => {});
  const view = render(<Action onIntent={onIntent} />);
  return { onIntent, button: screen.getByRole("button"), unmount: view.unmount };
};

describe("useActionIntent", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("ignores a pointer that crosses the control", () => {
    const { onIntent, button } = setup();
    fireEvent.pointerEnter(button);
    for (let step = 0; step < 10; step += 1) {
      jest.advanceTimersByTime(40);
      fireEvent.pointerMove(button);
    }
    fireEvent.pointerLeave(button);
    jest.advanceTimersByTime(1000);
    expect(onIntent).not.toHaveBeenCalled();
  });

  test("ignores a pointer that crosses an item of a command menu, which still selects it", () => {
    const onIntent = mock(() => {});
    render(<MenuAction onIntent={onIntent} />);
    const item = screen.getByRole("option", { name: "Delete" });
    fireEvent.pointerEnter(item);
    for (let step = 0; step < 10; step += 1) {
      jest.advanceTimersByTime(40);
      fireEvent.pointerMove(item);
    }
    expect(onIntent).not.toHaveBeenCalled();
    expect(item.getAttribute("aria-selected")).toBe("true");
    jest.advanceTimersByTime(50);
    expect(onIntent).toHaveBeenCalledTimes(1);
  });

  test("calls once for a pointer that rests, until it comes back", () => {
    const { onIntent, button } = setup();
    fireEvent.pointerEnter(button);
    jest.advanceTimersByTime(50);
    expect(onIntent).toHaveBeenCalledTimes(1);
    fireEvent.pointerMove(button);
    jest.advanceTimersByTime(1000);
    expect(onIntent).toHaveBeenCalledTimes(1);
    fireEvent.pointerLeave(button);
    fireEvent.pointerEnter(button);
    jest.advanceTimersByTime(50);
    expect(onIntent).toHaveBeenCalledTimes(2);
  });

  test("calls at once for a press with the main button only", () => {
    const { onIntent, button } = setup();
    fireEvent.pointerDown(button, { button: 2 });
    expect(onIntent).not.toHaveBeenCalled();
    fireEvent.pointerDown(button, { button: 0 });
    expect(onIntent).toHaveBeenCalledTimes(1);
  });

  test("ignores a touch and a removed control", () => {
    const { onIntent, button, unmount } = setup();
    fireEvent.pointerEnter(button, { pointerType: "touch" });
    fireEvent.pointerDown(button, { pointerType: "touch", button: 0 });
    jest.advanceTimersByTime(1000);
    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    unmount();
    jest.advanceTimersByTime(1000);
    expect(onIntent).not.toHaveBeenCalled();
  });

  test("ignores a held Tab key, and calls for a focus that rests", () => {
    const { onIntent, button } = setup();
    for (let step = 0; step < 6; step += 1) {
      button.focus();
      jest.advanceTimersByTime(33);
      button.blur();
    }
    jest.advanceTimersByTime(1000);
    expect(onIntent).not.toHaveBeenCalled();
    button.focus();
    jest.advanceTimersByTime(100);
    expect(onIntent).toHaveBeenCalledTimes(1);
  });
});
