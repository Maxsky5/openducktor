import type { WorkspaceSessionRefInput } from "@openducktor/contracts";
import {
  type ReactElement,
  type UIEvent,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { TaskExecutionSelectedFilePreview } from "@/components/features/agents/task-execution-file-preview";
import { useFileTabRegistry } from "./file-tab-registry";
import type { FileTabViewProps } from "./session-file-tabs-context";

type FileTabViewInput = FileTabViewProps & {
  onFileSaved: () => void;
  branch?: string | null;
  requireBranch?: boolean;
  /** A chat sends its session with the reads and saves of files in its folder. */
  workspaceSession?: WorkspaceSessionRefInput | undefined;
};

const SCROLL_RESTORE_FRAMES = 30;

/**
 * Shows one file of a file tab with the file viewer and editor. The editor state and the scroll
 * place stay in the file tab registry, so the view can mount again with them, such as after a move
 * to the other panel.
 */
export function FileTabView({
  runnerId,
  tab,
  ownerKey,
  isShown,
  focusRequest,
  onFocusDone,
  onKeep,
  onFileSaved,
  branch = null,
  requireBranch = false,
  workspaceSession,
}: FileTabViewInput): ReactElement {
  const registry = useFileTabRegistry();
  const { file, isPreview } = tab;
  const fileKey = taskExecutionSelectedFileKey(file);
  // Every view of the tab shares one editor state. A view that mounts again, as after a move to
  // the other panel, shows the same draft, and a save that ends after its view left still ends.
  const { store, archiveDraftRef } = registry.editor(ownerKey, file);
  const isDirty = useSyncExternalStore(store.subscribe, () => store.get().isDirty);
  const entryId = tab.id;
  // The first edit keeps a preview tab, so the next opened file never replaces a draft.
  useEffect(() => {
    if (isDirty && isPreview) onKeep(entryId);
  }, [entryId, isDirty, isPreview, onKeep]);
  const focus = useMemo(
    () => ({ request: focusRequest, onDone: onFocusDone }),
    [focusRequest, onFocusDone],
  );
  const root = useRef<HTMLDivElement | null>(null);
  useScrollRestore(root, isShown, () => registry.readScroll(ownerKey, fileKey));
  const onScroll = (event: UIEvent<HTMLDivElement>): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target === root.current) return;
    registry.reportScroll(ownerKey, fileKey, { top: target.scrollTop, left: target.scrollLeft });
  };
  return (
    <div ref={root} className="h-full min-h-0" onScrollCapture={onScroll}>
      <TaskExecutionSelectedFilePreview
        runnerId={runnerId}
        selectedFile={file}
        // The preview tab shows the old file until the next file is ready.
        preservePreviousSnapshot
        onFileSaved={onFileSaved}
        branch={branch}
        requireBranch={requireBranch}
        workspaceSession={workspaceSession}
        {...(workspaceSession ? { archiveDraftRef } : {})}
        isActive={isShown}
        store={store}
        focus={focus}
        surface="panel"
      />
    </div>
  );
}

/**
 * Puts the scroll place back each time the view shows. The content can render a few frames after
 * the view shows, so it tries again until the content is tall enough.
 */
function useScrollRestore(
  root: { current: HTMLDivElement | null },
  isShown: boolean,
  readScroll: () => { top: number; left: number } | null,
): void {
  const readSavedScroll = useEffectEvent(readScroll);
  useEffect(() => {
    if (!isShown) return;
    const scroll = readSavedScroll();
    if (!scroll || (scroll.top === 0 && scroll.left === 0)) return;
    let frame = 0;
    let waitedFrames = 0;
    const restore = (): void => {
      const scroller = root.current?.querySelector<HTMLElement>(".overflow-auto");
      if (scroller) {
        scroller.scrollTop = scroll.top;
        scroller.scrollLeft = scroll.left;
        if (Math.abs(scroller.scrollTop - scroll.top) < 1) return;
      }
      if (waitedFrames >= SCROLL_RESTORE_FRAMES) return;
      waitedFrames += 1;
      frame = requestAnimationFrame(restore);
    };
    frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [isShown, root]);
}
