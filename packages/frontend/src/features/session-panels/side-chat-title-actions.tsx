import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { type SideChatRow, useSideChatTitle } from "@openducktor/frontend-core/sessions/side-chats";
import { Ellipsis, LoaderCircle, Pencil, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { SessionRenameDialog } from "@/components/features/agents/session-rename-dialog";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function SideChatTitleActions({ row }: { row: SideChatRow }) {
  const title = useSideChatTitle(row.sideChat);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const renameMounted = useDialogPresence(renaming);
  useOnSessionViewHide(() => {
    setMenuOpen(false);
    setRenaming(false);
  });
  if (!title.available) return null;

  async function rename(name: string) {
    try {
      await title.rename(name);
      setRenaming(false);
    } catch {
      // The dialog keeps the draft and shows the mutation error.
    }
  }

  async function regenerate() {
    try {
      await title.regenerate();
      toast.success("Side chat name regenerated");
    } catch (error) {
      toast.error("Could not regenerate the side chat name", { description: errorMessage(error) });
    }
  }

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={(open) => setMenuOpen(open && !title.isPending)}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            variant="ghost"
            size="icon"
            className="size-7 aria-disabled:opacity-50"
            aria-label="Side chat actions"
            title="Side chat actions"
            aria-busy={title.isPending}
            aria-disabled={title.isPending}
          >
            {title.isPending ? (
              <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Ellipsis aria-hidden="true" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (renaming) event.preventDefault();
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              title.reset();
              setRenaming(true);
            }}
          >
            <Pencil aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void regenerate()}>
            <Sparkles aria-hidden="true" />
            Regenerate name
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {renameMounted && (
        <SessionRenameDialog
          kind="side_chat"
          open={renaming}
          initialTitle={row.title}
          isPending={title.isPending}
          error={title.error}
          onSave={(name) => void rename(name)}
          onClose={() => setRenaming(false)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}
