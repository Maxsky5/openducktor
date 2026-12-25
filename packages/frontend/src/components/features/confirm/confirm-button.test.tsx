import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ConfirmButton } from "./confirm-button";

const setup = (isRefreshing: boolean) => {
  const onConfirm = mock(() => {});
  const onSubmit = mock((event: React.FormEvent) => event.preventDefault());
  const ui = (refreshing: boolean, open = true) => (
    <Dialog open={open}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Delete task</DialogTitle>
        <form onSubmit={onSubmit}>
          <ConfirmButton
            type="submit"
            disabled={refreshing}
            isRefreshing={refreshing}
            refreshingLabel="Loading task details…"
            onClick={onConfirm}
          >
            Delete
          </ConfirmButton>
        </form>
      </DialogContent>
    </Dialog>
  );
  const view = render(ui(isRefreshing));
  const button = () => screen.getByRole<HTMLButtonElement>("button", { name: /Delete|Loading/ });
  return {
    onConfirm,
    onSubmit,
    button,
    show: (refreshing: boolean, open = true) => view.rerender(ui(refreshing, open)),
  };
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

  test("refuses each activation for 500 ms after the opening, with its normal look", () => {
    const { onConfirm, onSubmit, button } = setup(false);
    fireEvent.click(button());
    for (const elapsed of [100, 399]) {
      pass(elapsed);
      fireEvent.click(button());
      expect(button().disabled).toBe(false);
    }
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    pass(1);
    fireEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("refuses again when the dialog opens again", () => {
    const { onConfirm, button, show } = setup(false);
    pass(500);
    show(false, false);
    show(false, true);
    fireEvent.click(button());
    expect(onConfirm).not.toHaveBeenCalled();
    pass(500);
    fireEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  test("refuses clicks while the reads of the opening run, and names a long read", () => {
    const { onConfirm, button, show } = setup(true);
    pass(399);
    expect(button().disabled).toBe(false);
    expect(button().textContent).toBe("Delete");
    pass(1);
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe("Loading task details…");
    pass(1000);
    fireEvent.click(button());
    expect(onConfirm).not.toHaveBeenCalled();

    show(false);
    expect(button().textContent).toBe("Delete");
    fireEvent.click(button());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
