import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConfirmButton } from "./confirm-button";

const setup = () => {
  const onClick = mock(() => {});
  const ui = (isRefreshing: boolean) => (
    <ConfirmButton disabled={isRefreshing} isRefreshing={isRefreshing} onClick={onClick}>
      Delete
    </ConfirmButton>
  );
  const view = render(ui(true));
  const button = screen.getByRole<HTMLButtonElement>("button");
  return { onClick, button, refresh: (next: boolean) => view.rerender(ui(next)) };
};

describe("ConfirmButton", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("refuses a click during a short read without a change of its look", () => {
    const { onClick, button, refresh } = setup();
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();

    refresh(false);
    expect(button.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("looks disabled when a read takes long, and starts over for the next read", () => {
    const { button, refresh } = setup();
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(button.disabled).toBe(true);
    refresh(false);
    expect(button.disabled).toBe(false);
    refresh(true);
    expect(button.disabled).toBe(false);
  });
});
