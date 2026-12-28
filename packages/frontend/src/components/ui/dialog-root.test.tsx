import { SessionViewShownContext } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { DialogEnabledContext } from "./dialog-enabled-context";
import { hasOpenDialog } from "./open-dialogs";
import { Sheet, SheetContent, SheetTitle } from "./sheet";

afterEach(cleanup);

describe("hasOpenDialog", () => {
  test("reports each open dialog and sheet until it closes or unmounts", () => {
    const renderRoots = (dialogOpen: boolean, sheetOpen: boolean) => (
      <>
        <Dialog open={dialogOpen}>
          <DialogContent>
            <DialogTitle>Dialog</DialogTitle>
          </DialogContent>
        </Dialog>
        <Sheet modal={false} open={sheetOpen}>
          <SheetContent>
            <SheetTitle>Sheet</SheetTitle>
          </SheetContent>
        </Sheet>
      </>
    );
    const view = render(renderRoots(false, false));
    expect(hasOpenDialog()).toBe(false);

    view.rerender(renderRoots(true, true));
    expect(hasOpenDialog()).toBe(true);

    view.rerender(renderRoots(false, true));
    expect(hasOpenDialog()).toBe(true);

    view.rerender(renderRoots(false, false));
    expect(hasOpenDialog()).toBe(false);

    view.rerender(renderRoots(true, false));
    view.unmount();
    expect(hasOpenDialog()).toBe(false);
  });

  test("stays closed when either DialogEnabledContext or SessionViewShownContext is false", () => {
    const tree = (enabled: boolean, shown: boolean) => (
      <DialogEnabledContext.Provider value={enabled}>
        <SessionViewShownContext value={shown}>
          <Dialog open>
            <DialogContent>
              <DialogTitle>Session modal</DialogTitle>
            </DialogContent>
          </Dialog>
        </SessionViewShownContext>
      </DialogEnabledContext.Provider>
    );

    const view = render(tree(true, true));
    expect(screen.getByText("Session modal")).toBeTruthy();

    // Remote disconnect closes session dialogs even while the session view is shown.
    view.rerender(tree(false, true));
    expect(screen.queryByText("Session modal")).toBeNull();

    // Hiding the session view closes session dialogs even while connected.
    view.rerender(tree(true, false));
    expect(screen.queryByText("Session modal")).toBeNull();
  });
});
