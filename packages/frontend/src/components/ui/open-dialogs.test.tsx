import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { afterModalDialogs } from "./open-dialogs";
import { Sheet, SheetContent, SheetTitle } from "./sheet";

afterEach(cleanup);

/** A dialog that opens without a user action, such as Diagnostics after a failure. */
function AutomaticDialog({ title, needed = true }: { title: string; needed?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(
    () =>
      afterModalDialogs(() => {
        if (needed) setOpen(true);
        return needed;
      }),
    [needed],
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
      </DialogContent>
    </Dialog>
  );
}

const settle = () => act(async () => {});
const titles = () => screen.queryAllByRole("dialog").map((dialog) => dialog.textContent);

test("automatic dialogs wait for an open modal sheet, then show one after the other", async () => {
  const ui = (sheetOpen: boolean) => (
    <>
      <Sheet open={sheetOpen}>
        <SheetContent closeButton={null}>
          <SheetTitle>Sheet</SheetTitle>
        </SheetContent>
      </Sheet>
      <AutomaticDialog title="Not needed" needed={false} />
      <AutomaticDialog title="First" />
      <AutomaticDialog title="Second" />
    </>
  );
  const view = render(ui(true));
  await settle();
  expect(titles()).toEqual(["Sheet"]);

  view.rerender(ui(false));
  await settle();
  expect(titles()).toEqual(["FirstClose"]);

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await settle();
  expect(titles()).toEqual(["SecondClose"]);
});
