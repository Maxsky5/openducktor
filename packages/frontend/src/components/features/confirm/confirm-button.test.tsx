import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmButton } from "./confirm-button";

const setup = () => {
  const onConfirm = mock(() => {});
  const ui = (isRefreshing: boolean) => (
    <ConfirmButton
      disabled={isRefreshing}
      isRefreshing={isRefreshing}
      refreshingLabel="Loading task details…"
      onClick={onConfirm}
    >
      Delete
    </ConfirmButton>
  );
  const view = render(ui(true));
  const button = screen.getByRole<HTMLButtonElement>("button");
  return { onConfirm, button, show: (refreshing: boolean) => view.rerender(ui(refreshing)) };
};

const pass = (ms: number): void =>
  act(() => {
    jest.advanceTimersByTime(ms);
  });

describe("ConfirmButton", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("refuses clicks while the reads of the opening run, and names a long read", () => {
    const { onConfirm, button, show } = setup();
    pass(399);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Delete");
    pass(1);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Loading task details…");
    pass(1000);
    fireEvent.click(button);
    expect(onConfirm).not.toHaveBeenCalled();

    show(false);
    expect(button.textContent).toBe("Delete");
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
