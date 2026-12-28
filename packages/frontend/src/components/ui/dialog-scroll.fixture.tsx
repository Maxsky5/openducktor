// Real-browser fixture for dialog-scroll.browser.test.ts. The `variant` query parameter picks the
// dialog layout and `theme` picks `light` or `dark`.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { cn } from "@/lib/utils";
import {
  DIALOG_PADDED_BODY_CLASS_NAME,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

type Variant = "default-form" | "default-direct" | "bare-default" | "p0-form";

function TallFields() {
  return (
    <div className="space-y-4">
      {Array.from({ length: 12 }, (_, index) => (
        <div
          key={index}
          data-body-item={index}
          className="rounded-md border border-border bg-card p-3 text-sm"
        >
          <p className="font-medium">Field {index + 1}</p>
          <p className="text-muted-foreground">
            Tall dialog content row {index + 1} that overflows a 480 px window.
          </p>
        </div>
      ))}
    </div>
  );
}

function Fixture({ variant }: { variant: Variant }) {
  if (variant === "default-form") {
    return (
      <Dialog open>
        <DialogContent motion="instant" resize className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Start Builder session</DialogTitle>
            <DialogDescription>Configure the session before starting.</DialogDescription>
          </DialogHeader>
          <form className="flex min-h-0 flex-1 flex-col">
            <DialogBody className={cn(DIALOG_PADDED_BODY_CLASS_NAME, "pt-2 pb-4")}>
              <TallFields />
            </DialogBody>
            <DialogFooter className="mt-0 flex w-full items-stretch border-t border-border pt-5 sm:items-center">
              <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
                Cancel
              </button>
              <button type="submit" className="h-9 rounded-md bg-primary px-3 text-sm">
                Start session
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  if (variant === "default-direct") {
    return (
      <Dialog open>
        <DialogContent motion="instant" resize className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Git conflict detected</DialogTitle>
            <DialogDescription>Inspect the conflicted files and git output.</DialogDescription>
          </DialogHeader>
          <DialogBody className={cn(DIALOG_PADDED_BODY_CLASS_NAME, "pt-4")}>
            <TallFields />
          </DialogBody>
          <DialogFooter className="mt-0 border-t border-border pt-5">
            <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
              Close
            </button>
            <button type="button" className="h-9 rounded-md bg-primary px-3 text-sm">
              Resolve
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (variant === "p0-form") {
    return (
      <Dialog open>
        <DialogContent motion="instant" className="p-0 sm:max-w-lg">
          <form className="flex min-h-0 flex-1 flex-col">
            <DialogHeader className="border-b border-border px-6 py-4">
              <DialogTitle>Edit action</DialogTitle>
              <DialogDescription>Actions are repository commands.</DialogDescription>
            </DialogHeader>
            <DialogBody className="px-6 py-4">
              <TallFields />
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-6 py-4">
              <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
                Cancel
              </button>
              <button type="submit" className="h-9 rounded-md bg-primary px-3 text-sm">
                Save action
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open>
      <DialogContent motion="instant">
        <DialogHeader>
          <DialogTitle>Default dialog</DialogTitle>
          <DialogDescription>Uses default padding and layout.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <TallFields />
        </DialogBody>
        <DialogFooter>
          <button type="button" className="h-9 rounded-md border border-border px-3 text-sm">
            Cancel
          </button>
          <button type="button" className="h-9 rounded-md bg-primary px-3 text-sm">
            Confirm
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}
const variantParam = params.get("variant");
const variant: Variant =
  variantParam === "default-form" ||
  variantParam === "default-direct" ||
  variantParam === "bare-default" ||
  variantParam === "p0-form"
    ? variantParam
    : "default-form";

const container = document.getElementById("fixture");
if (!container) throw new Error("The browser test mount is missing.");
const root = createRoot(container);
flushSync(() => root.render(<Fixture variant={variant} />));
