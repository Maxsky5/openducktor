import {
  cloneRepositorySchema,
  type CloneRepository,
  type RunnerSummary,
} from "@openducktor/contracts";
import {
  checkoutSetupError,
  cloneDestination,
  cloneProviderOptions,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { FolderOpen, GitFork, LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { FolderPickerDialog } from "./folder-picker-dialog";

type CloneRepositoryFormProps = {
  runner: RunnerSummary;
  repository?: CloneRepository;
  pending: boolean;
  disabled: boolean;
  onClone: (repository: CloneRepository, destination: string) => Promise<void>;
};

export function CloneRepositoryForm({
  runner,
  repository,
  pending,
  disabled,
  onClone,
}: CloneRepositoryFormProps) {
  const id = useId();
  const [provider, setProvider] = useState("github");
  const [url, setUrl] = useState("");
  const [destination, setDestination] = useState("");
  const [browse, setBrowse] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source = cloneRepositorySchema.safeParse(repository ?? { provider, url });
  const path = destination.trim();
  const invalidUrl = !source.success && Boolean(repository || url);
  const ready = source.success && path.length > 0;
  const locked = disabled || pending;
  const submit = async () => {
    if (!ready || locked) return;
    setError(null);
    try {
      await onClone(source.data, path);
    } catch (cause) {
      setError(checkoutSetupError(cause));
    }
  };
  return (
    <Collapsible disabled={locked} className="min-w-0">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="outline">
          <GitFork data-icon="inline-start" />
          Clone a repository
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <fieldset
          className="mt-3 grid min-w-0 gap-4 rounded-lg border border-border p-4"
          disabled={locked}
        >
          {repository ? (
            <p className="break-all font-mono text-xs">{repository.url}</p>
          ) : (
            <>
              <div className="grid gap-1.5">
                <span id={`${id}-provider`} className="text-sm font-medium">
                  Git provider
                </span>
                <Combobox
                  triggerAriaLabelledBy={`${id}-provider`}
                  value={provider}
                  onValueChange={setProvider}
                  options={cloneProviderOptions}
                  searchable={false}
                  disabled={locked}
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-url`}>Git URL</Label>
                <Input
                  id={`${id}-url`}
                  value={url}
                  placeholder="git@github.com:owner/project.git"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setUrl(event.currentTarget.value)}
                  aria-invalid={invalidUrl}
                  aria-describedby={`${id}-hint`}
                />
              </div>
            </>
          )}
          <p
            id={`${id}-hint`}
            className={invalidUrl ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
          >
            {invalidUrl
              ? "Use an HTTPS or SSH URL without credentials, a query, or a fragment."
              : `Git uses the credentials on ${runner.displayName}. Keep tokens and passwords out of the URL.`}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-path`}>New destination folder</Label>
            <div className="flex items-center gap-2">
              <Input
                id={`${id}-path`}
                value={destination}
                onChange={(event) => setDestination(event.currentTarget.value)}
                spellCheck={false}
                placeholder="Full path to a new folder"
              />
              <Button
                type="button"
                variant="outline"
                aria-label="Choose parent folder"
                onClick={() => setBrowse(true)}
              >
                <FolderOpen aria-hidden />
              </Button>
            </div>
          </div>
          {ready && (
            <p className="break-words text-sm">
              Clone <span className="break-all font-mono">{source.data.url}</span> to{" "}
              <span className="break-all font-mono">{path}</span> on{" "}
              <strong>{runner.displayName}</strong>?
            </p>
          )}
          <Button
            className="justify-self-start"
            type="button"
            disabled={!ready || locked}
            aria-busy={pending}
            onClick={() => void submit()}
          >
            {pending ? (
              <LoaderCircle className="animate-spin" aria-hidden />
            ) : (
              <GitFork aria-hidden />
            )}
            {pending ? "Cloning…" : `Clone on ${runner.displayName}`}
          </Button>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </fieldset>
      </CollapsibleContent>
      {browse ? (
        <FolderPickerDialog
          open
          onOpenChange={setBrowse}
          title="Choose parent folder"
          runnerId={runner.runnerId}
          description={`Git creates the new folder on ${runner.displayName}.`}
          confirmLabel="Use this folder"
          onConfirm={(parent) => {
            setDestination(cloneDestination(parent, source.data?.url));
            setBrowse(false);
          }}
        />
      ) : null}
    </Collapsible>
  );
}
