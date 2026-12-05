import type { AgentAssetIssue, AgentAssetKind, RuntimeKind } from "@openducktor/contracts";
import { Plus, X } from "lucide-react";
import { type ReactElement, type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { SecretField } from "./agent-asset-form-model";
import { CodeText } from "./agent-asset-code-text";
import { runtimeList } from "./agent-asset-labels";
import type { AgentAssetFormController, AgentAssetTextField } from "./use-agent-asset-form";

const NAME_PLACEHOLDERS = {
  mcp_server: "docs-search",
  skill: "review-pull-request",
  subagent: "code-reviewer",
} as const;

export type SectionProps = { form: AgentAssetFormController };

export function FieldIssues({
  id,
  issues,
  runtimes = [],
}: {
  id?: string;
  issues: readonly AgentAssetIssue[];
  runtimes?: readonly RuntimeKind[] | undefined;
}): ReactElement | null {
  if (issues.length === 0) return null;
  const grouped = new Map<string, RuntimeKind[]>();
  for (const issue of issues) {
    const runtimes = grouped.get(issue.message) ?? [];
    if (issue.runtimeKind) runtimes.push(issue.runtimeKind);
    grouped.set(issue.message, runtimes);
  }
  return (
    <ul
      id={id}
      className="flex flex-col gap-0.5 text-xs text-destructive dark:text-destructive-muted"
    >
      {[...grouped].map(([message, owners]) => {
        const everyRuntime =
          owners.length === runtimes.length && runtimes.every((item) => owners.includes(item));
        return (
          <li key={message}>
            {owners.length > 0 && !everyRuntime ? `${runtimeList(owners)}: ` : null}
            {message}
          </li>
        );
      })}
    </ul>
  );
}

function Field({
  id,
  label,
  issues,
  runtimes,
  children,
}: {
  id: string;
  label: string;
  issues: readonly AgentAssetIssue[];
  runtimes?: readonly RuntimeKind[];
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      <FieldIssues id={`${id}-issues`} issues={issues} runtimes={runtimes} />
    </div>
  );
}

const invalidProps = (id: string, issues: readonly AgentAssetIssue[]) =>
  issues.length > 0
    ? { "aria-invalid": true, "aria-describedby": `${id}-issues` }
    : { "aria-invalid": undefined, "aria-describedby": undefined };
const INVALID_INPUT = "aria-[invalid=true]:border-destructive";

function TextField({
  form,
  field,
  label,
  className,
  placeholder,
}: SectionProps & {
  field: Exclude<AgentAssetTextField, "instructions">;
  label: string;
  className?: string;
  placeholder?: string;
}): ReactElement {
  const id = useId();
  const issues = form.meta.issuesFor(field);
  return (
    <Field id={id} label={label} issues={issues} runtimes={form.state.runtimes}>
      <Input
        id={id}
        {...invalidProps(id, issues)}
        className={cn(className, INVALID_INPUT)}
        placeholder={placeholder}
        value={form.state[field]}
        onChange={(event) => form.actions.setText(field, event.target.value)}
      />
    </Field>
  );
}

function ListField({
  label,
  labelId,
  count,
  issues,
  onAdd,
  children,
}: {
  label: string;
  labelId?: string;
  count: number;
  issues: readonly AgentAssetIssue[];
  onAdd: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span id={labelId} className="text-sm font-medium">
          {label}
        </span>
        {count > 0 ? (
          <Button type="button" size="sm" variant="ghost" className="-mr-2" onClick={onAdd}>
            <Plus data-icon="inline-start" />
            Add
          </Button>
        ) : null}
      </div>
      {count === 0 ? (
        <button
          type="button"
          className="flex h-9 items-center justify-center gap-1.5 rounded-md border border-dashed border-muted-foreground/40 px-3 text-sm text-muted-foreground outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onAdd}
        >
          <Plus className="size-4" aria-hidden />
          Add {label.toLowerCase().replace(/s$/, "")}
        </button>
      ) : null}
      {children}
      <FieldIssues issues={issues} />
    </div>
  );
}

const SECRET_ENTRIES = {
  env: { noun: "variable", namePlaceholder: "API_KEY" },
  headers: { noun: "header", namePlaceholder: "Authorization" },
} as const;

function SecretRow({
  kind,
  field,
  onChange,
  onRemove,
}: {
  kind: "env" | "headers";
  field: SecretField;
  onChange: (change: Partial<SecretField>) => void;
  onRemove: () => void;
}): ReactElement {
  const kept = "keep" in field.value;
  const entry = SECRET_ENTRIES[kind];
  const name = field.key || `new ${entry.noun}`;
  return (
    <div className="flex items-center gap-2">
      <Input
        aria-label={`Name of the ${entry.noun}`}
        className="w-40 font-mono"
        placeholder={entry.namePlaceholder}
        value={field.key}
        disabled={kept}
        onChange={(event) => onChange({ key: event.target.value })}
      />
      <Input
        aria-label={`Value of ${name}`}
        className="flex-1 font-mono"
        type="password"
        autoComplete="off"
        placeholder={kept ? "Saved value. Type to replace it." : "Value"}
        value={"set" in field.value ? field.value.set : ""}
        onChange={(event) => onChange({ value: { set: event.target.value } })}
      />
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-8"
        aria-label={`Remove ${field.key || "entry"}`}
        onClick={onRemove}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

function SecretList({
  form,
  field,
  label,
}: {
  form: AgentAssetFormController;
  field: "env" | "headers";
  label: string;
}): ReactElement {
  const fields = form.state[field];
  const { addSecret, updateSecret, removeSecret } = form.actions;
  return (
    <ListField
      label={label}
      count={fields.length}
      issues={form.meta.issuesFor(field)}
      onAdd={() => addSecret(field)}
    >
      {fields.map((item) => (
        <SecretRow
          key={item.id}
          kind={field}
          field={item}
          onChange={(change) => updateSecret(field, item.id, change)}
          onRemove={() => removeSecret(field, item.id)}
        />
      ))}
    </ListField>
  );
}

function ArgumentList({ form }: SectionProps): ReactElement {
  const labelId = useId();
  const { args } = form.state;
  const { addArgument, setArgument, removeArgument } = form.actions;
  return (
    <ListField
      label="Arguments"
      labelId={labelId}
      count={args.length}
      issues={form.meta.issuesFor("args")}
      onAdd={addArgument}
    >
      <ol aria-labelledby={labelId} className="flex flex-col gap-2">
        {args.map((arg, index) => (
          <li key={arg.id} className="flex items-center gap-2">
            <Input
              aria-label={`Argument ${index + 1}`}
              className="flex-1 font-mono"
              value={arg.value}
              onChange={(event) => setArgument(arg.id, event.target.value)}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={`Remove argument ${index + 1}`}
              onClick={() => removeArgument(arg.id)}
            >
              <X className="size-3.5" />
            </Button>
          </li>
        ))}
      </ol>
    </ListField>
  );
}

export function NameField({ form }: SectionProps): ReactElement {
  return (
    <TextField
      form={form}
      field="name"
      label="Name"
      placeholder={NAME_PLACEHOLDERS[form.state.kind]}
    />
  );
}

export function McpFields({ form }: SectionProps): ReactElement {
  const mono = "font-mono";
  return (
    <>
      {form.state.transport === "stdio" ? (
        <>
          <TextField
            form={form}
            field="command"
            label="Command"
            className={mono}
            placeholder="npx"
          />
          <ArgumentList form={form} />
          <SecretList form={form} field="env" label="Environment variables" />
        </>
      ) : (
        <>
          <TextField
            form={form}
            field="url"
            label="URL"
            className={mono}
            placeholder="https://example.com/mcp"
          />
          <SecretList form={form} field="headers" label="Headers" />
        </>
      )}
    </>
  );
}

export function DescriptionField({ form }: SectionProps): ReactElement {
  const id = useId();
  const issues = form.meta.issuesFor("description");
  return (
    <Field id={id} label="Description" issues={issues} runtimes={form.state.runtimes}>
      <Textarea
        id={id}
        {...invalidProps(id, issues)}
        rows={1}
        className={cn(
          "field-sizing-content min-h-9 max-h-[calc(8.5rem+2px)] resize-none overflow-y-auto py-2",
          INVALID_INPUT,
        )}
        placeholder="What it does, and when an agent should use it"
        value={form.state.description}
        onChange={(event) => form.actions.setText("description", event.target.value)}
      />
    </Field>
  );
}

const INSTRUCTION_HINTS = {
  skill: "Markdown. Every runtime gets it as the body of its SKILL.md.",
  subagent:
    "Markdown. Claude, OpenCode, and Antigravity get it as the body of the file. Codex gets it as developer_instructions.",
  mcp_server: "",
} satisfies Record<AgentAssetKind, string>;

const INSTRUCTION_PLACEHOLDERS = {
  skill: "Review the pull request:\n1. Read the diff.\n2. List the risks.\n3. Suggest the fixes.",
  subagent: "You review code. Read the diff, then list the risks and the fixes.",
  mcp_server: "",
} satisfies Record<AgentAssetKind, string>;

/** The instructions, in an editor that fills the page. */
export function InstructionsField({ form }: SectionProps): ReactElement {
  const id = useId();
  const hintId = useId();
  const issues = form.meta.issuesFor("instructions");
  const { kind } = form.state;
  return (
    <div className="flex flex-1 flex-col gap-1.5">
      <Label htmlFor={id}>Instructions</Label>
      <p id={hintId} className="text-xs text-muted-foreground">
        <CodeText text={INSTRUCTION_HINTS[kind]} />
      </p>
      <Textarea
        id={id}
        aria-describedby={issues.length > 0 ? `${hintId} ${id}-issues` : hintId}
        aria-invalid={issues.length > 0 || undefined}
        className={cn("min-h-64 flex-1 resize-none font-mono text-xs", INVALID_INPUT)}
        placeholder={INSTRUCTION_PLACEHOLDERS[kind]}
        value={form.state.instructions}
        onChange={(event) => form.actions.setText("instructions", event.target.value)}
      />
      <FieldIssues id={`${id}-issues`} issues={issues} />
    </div>
  );
}
