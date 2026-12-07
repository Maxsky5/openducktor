import type { RuntimeKind } from "@openducktor/contracts";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RuntimeProfileListField } from "./settings-runtime-profile-fields";
import { useStableRowKeys } from "./settings-runtime-profile-row-keys";

type ArgumentsEditorProps = {
  baseId: string;
  runtimeKind: RuntimeKind;
  acceptsArguments: boolean;
  argumentsList: string[];
  rowErrorsByIndex: Readonly<Record<number, string>>;
  disabled: boolean;
  onUpdateArguments: (updater: (current: string[]) => string[]) => void;
};

const UNSUPPORTED_ARGUMENTS_NOTICES = {
  antigravity: (
    <>
      OpenDucktor starts <code className="font-mono">agy acp</code> without options so that its own
      sandbox and permission settings apply.
    </>
  ),
  claude: null,
  codex: null,
  opencode: null,
} as const satisfies Record<RuntimeKind, ReactNode>;

const swapItems = (items: string[], firstIndex: number, secondIndex: number): string[] => {
  const first = items[firstIndex];
  const second = items[secondIndex];
  if (first === undefined || second === undefined) return items;
  const next = [...items];
  next[firstIndex] = second;
  next[secondIndex] = first;
  return next;
};

type LaunchArgumentRowProps = {
  value: string;
  index: number;
  totalCount: number;
  error: string | null;
  shouldFocus: boolean;
  disabled: boolean;
  onFocused: () => void;
  onChange: (nextValue: string) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
};

function LaunchArgumentRow({
  value,
  index,
  totalCount,
  error,
  shouldFocus,
  disabled,
  onFocused,
  onChange,
  onMoveUp,
  onMoveDown,
  onRemove,
}: LaunchArgumentRowProps): ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!shouldFocus) return;
    const input = inputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.scrollIntoView?.({ block: "nearest" });
    }
    onFocused();
  }, [shouldFocus, onFocused]);

  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          aria-label={`Launch argument ${index + 1}`}
          aria-invalid={Boolean(error)}
          value={value}
          disabled={disabled}
          placeholder="--option"
          className="flex-1 font-mono text-xs placeholder:font-sans aria-[invalid=true]:border-destructive"
          onChange={(event) => onChange(event.currentTarget.value)}
        />
        {totalCount > 1 ? (
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground"
              aria-label={`Move argument ${index + 1} up`}
              disabled={disabled || index === 0}
              onClick={onMoveUp}
            >
              <ArrowUp className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-foreground"
              aria-label={`Move argument ${index + 1} down`}
              disabled={disabled || index === totalCount - 1}
              onClick={onMoveDown}
            >
              <ArrowDown className="size-3.5" />
            </Button>
          </div>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-destructive"
          aria-label={`Remove argument ${index + 1}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X className="size-4" />
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive dark:text-destructive-muted">
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function RuntimeProfileArgumentsEditor({
  baseId,
  runtimeKind,
  acceptsArguments,
  argumentsList,
  rowErrorsByIndex,
  disabled,
  onUpdateArguments,
}: ArgumentsEditorProps): ReactElement {
  const { pairRows, appendKey, removeKeyAt, swapKeys } = useStableRowKeys(
    argumentsList.length,
    `${baseId}-arg`,
  );
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const clearFocusIndex = useCallback(() => setFocusIndex(null), []);

  if (!acceptsArguments) {
    const notice =
      UNSUPPORTED_ARGUMENTS_NOTICES[runtimeKind] ??
      "This runtime does not accept custom launch arguments so that OpenDucktor can manage its session and permission settings.";
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-foreground">Launch arguments</p>
        <p className="rounded-md border border-border bg-well-60 px-3 py-2 text-xs text-muted-foreground">
          {notice}
        </p>
      </div>
    );
  }

  const rows = pairRows(argumentsList);

  const handleAddArgument = (): void => {
    const nextIndex = argumentsList.length;
    appendKey();
    setFocusIndex(nextIndex);
    onUpdateArguments((current) => [...current, ""]);
  };

  const handleMoveArgument = (fromIndex: number, toIndex: number): void => {
    if (toIndex < 0 || toIndex >= argumentsList.length) return;
    swapKeys(fromIndex, toIndex);
    onUpdateArguments((current) => swapItems(current, fromIndex, toIndex));
  };

  const handleRemoveArgument = (index: number): void => {
    setFocusIndex(null);
    removeKeyAt(index);
    onUpdateArguments((current) => current.filter((_, idx) => idx !== index));
  };

  return (
    <RuntimeProfileListField
      title="Launch arguments"
      description="Passed directly to the harness executable. Put credentials in secret variables, because process lists show launch arguments."
      actionLabel="Add argument"
      count={rows.length}
      disabled={disabled}
      onAdd={handleAddArgument}
    >
      <ol className="flex flex-col gap-2">
        {rows.map(({ item: arg, rowKey, index }) => (
          <LaunchArgumentRow
            key={rowKey}
            value={arg}
            index={index}
            totalCount={rows.length}
            error={rowErrorsByIndex[index] ?? null}
            shouldFocus={focusIndex === index}
            disabled={disabled}
            onFocused={clearFocusIndex}
            onChange={(nextValue) =>
              onUpdateArguments((current) =>
                current.map((item, idx) => (idx === index ? nextValue : item)),
              )
            }
            onMoveUp={() => handleMoveArgument(index, index - 1)}
            onMoveDown={() => handleMoveArgument(index, index + 1)}
            onRemove={() => handleRemoveArgument(index)}
          />
        ))}
      </ol>
    </RuntimeProfileListField>
  );
}
