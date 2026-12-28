import type {
  AgentAssetFormField,
  AgentAssetKind,
  AgentAssetNativeFormat,
  AgentAssetOptionValue,
  RuntimeKind,
} from "@openducktor/contracts";
import { ChevronDown } from "lucide-react";
import type { RuntimeModelCatalogResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { memo, type ReactElement, type ReactNode, useId, useMemo, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Badge } from "@/components/ui/badge";
import type { ComboboxOption } from "@/components/ui/combobox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FieldIssues, type SectionProps } from "./agent-asset-form-sections";
import type { AgentAssetFormController } from "./use-agent-asset-form";
import type { NativeSection } from "./agent-asset-form-targets";
import { displayPath, runtimeLabel, runtimeList, TRACKED_FILE_NOTICE } from "./agent-asset-labels";
import { CodeText } from "./agent-asset-code-text";
import { ModelReadFailure } from "./agent-asset-model-fields";
import { modelOptions } from "./agent-asset-model-options";
import { OptionControl } from "./agent-asset-option-controls";
import { OptionGroup, OptionRowFrame } from "./agent-asset-option-rows";
import {
  type OptionField,
  optionDefault,
  optionLabel,
  optionSections,
  runtimeFields,
  setCount,
} from "./native-option-fields";

const TEXT_PLACEHOLDERS = {
  skill: { yaml: "hooks:\n  PreToolUse: []", toml: "", json: "" },
  subagent: { yaml: "hooks:\n  PreToolUse: []", toml: "features.apps = false", json: "" },
  mcp_server: { yaml: "", toml: 'tools.search.approval_mode = "approve"', json: "{}" },
} satisfies Record<AgentAssetKind, Record<AgentAssetNativeFormat, string>>;

const NO_MODELS: readonly ComboboxOption[] = [];

type RuntimePageProps = SectionProps & { section: NativeSection; runtimeKind: RuntimeKind };

/**
 * The fields that one runtime reads in the file of its copy. An MCP server shows only the options
 * of its transport, and a deprecated option only while the file sets it.
 */
const useRuntimeFields = ({ form, section, runtimeKind }: RuntimePageProps) => {
  const { kind, transport } = form.state;
  const { targets } = form.meta;
  const fields = useMemo(
    () =>
      runtimeFields(
        runtimeKind,
        section.runtimes.map((reader) => ({
          runtimeKind: reader,
          fields: targets.nativeFields(reader, kind),
        })),
      ),
    [runtimeKind, section.runtimes, targets, kind],
  );
  const applies = (field: OptionField) =>
    kind !== "mcp_server" || field.transport === undefined || field.transport === transport;
  return {
    ...fields,
    options: fields.options.filter(
      (field) => applies(field) && (!field.deprecated || section.options[field.key] !== undefined),
    ),
    textOnly: fields.textOnly.filter(applies),
  };
};

/** The number of options that the file of the runtime sets. */
export const useSetOptionCount = (props: RuntimePageProps): number =>
  setCount(useRuntimeFields(props).options, props.section.options);

/** The issues of the native text of the file of a section. */
const sectionIssues = (form: SectionProps["form"], section: NativeSection) => {
  const runtimes = new Set(section.runtimes);
  return form.meta
    .issuesFor("nativeText")
    .filter((issue) => issue.runtimeKind === null || runtimes.has(issue.runtimeKind));
};

/** A description in the words of its control: a yes/no option says On and Off. */
function DescriptionText({ field, text }: { field: OptionField; text: string }): ReactElement {
  if (field.type === "boolean") {
    return <CodeText text={text.replace(/`?\btrue\b`?/g, "On").replace(/`?\bfalse\b`?/g, "Off")} />;
  }
  return <CodeText text={text} values={field.type === "enum" ? field.values : []} />;
}

/** One option. It renders again only when its own value or state changes. */
const OptionRow = memo(function OptionRow({
  field,
  fallback,
  inactive,
  models,
  modelResource,
  runtimeKind,
  runtimes,
  value,
  setOption,
}: {
  field: OptionField;
  fallback: string | null;
  /** True while the option has no effect, because another option lacks the value it needs. */
  inactive: boolean;
  models: readonly ComboboxOption[];
  /** The read of the models, for a field that picks one. */
  modelResource: RuntimeModelCatalogResource | null;
  runtimeKind: RuntimeKind;
  /** The runtimes of the file, which share its options. */
  runtimes: readonly RuntimeKind[];
  value: AgentAssetOptionValue | undefined;
  setOption: AgentAssetFormController["actions"]["setOption"];
}): ReactElement {
  const labelId = useId();
  const onChange = (next: AgentAssetOptionValue | undefined) =>
    setOption(runtimes, field.key, next);
  const descriptionId = useId();
  const others = field.runtimes.filter((reader) => reader !== runtimeKind);
  const { description } = field;
  const label = optionLabel(field);
  return (
    <OptionRowFrame
      className="group"
      labelId={labelId}
      label={label}
      nativeKey={field.key}
      extras={
        <>
          {others.length > 0 ? (
            <span
              className="inline-flex items-center gap-1 self-center"
              title={`Also read by ${runtimeList(others)}`}
            >
              {others.map((reader) => (
                <AgentRuntimeIcon key={reader} runtimeKind={reader} className="size-3" />
              ))}
              <span className="sr-only">Also read by {runtimeList(others)}</span>
            </span>
          ) : null}
          {value === undefined ? null : (
            <button
              type="button"
              className="-my-0.5 ml-1 rounded-sm px-1 py-0.5 text-xs font-medium text-foreground/80 underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Reset ${label} to the default`}
              onClick={() => onChange(undefined)}
            >
              Reset
            </button>
          )}
          <ModelReadFailure resource={modelResource} />
        </>
      }
      description={
        <>
          <span
            id={descriptionId}
            className="line-clamp-2 text-xs text-muted-foreground group-focus-within:line-clamp-none"
            title={description}
          >
            <DescriptionText field={field} text={description} />
          </span>
          {inactive && field.requires ? (
            <span className="text-xs text-muted-foreground">
              Needs <code className="font-mono text-[11px]">{field.requires.key}</code> set to{" "}
              <code className="font-mono text-[11px]">{field.requires.value}</code>.
            </span>
          ) : null}
        </>
      }
    >
      <OptionControl
        field={field}
        fallback={fallback}
        disabled={inactive && value === undefined}
        models={models}
        value={value}
        labelId={labelId}
        descriptionId={descriptionId}
        onChange={onChange}
      />
    </OptionRowFrame>
  );
});

/** The text of the fields of the file that the options do not cover. */
function OtherFieldsCard({
  form,
  section,
  runtimeKind,
  textOnly,
}: RuntimePageProps & { textOnly: readonly OptionField[] }): ReactElement {
  const textId = useId();
  const [textOpen, setTextOpen] = useState(section.text.trim() !== "");
  const issues = sectionIssues(form, section);
  const open = textOpen || issues.length > 0;
  const sharing = section.runtimes.filter((reader) => reader !== runtimeKind);
  return (
    <Collapsible
      open={open}
      onOpenChange={setTextOpen}
      className="rounded-md border border-border bg-card"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-4 py-3 text-left text-sm font-medium outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronDown
          className={cn("size-4 shrink-0 transition-transform", !open && "-rotate-90")}
          aria-hidden
        />
        Other fields as {section.format.toUpperCase()}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1.5 border-t border-border px-4 py-3">
        <label htmlFor={textId} className="text-xs text-muted-foreground">
          {sharing.length > 0 ? `${runtimeList(sharing)} read this text too. ` : null}
          The fields that the options above do not cover
          {textOnly.length > 0 ? `, such as ${textOnly.map((field) => field.key).join(", ")}` : ""}.
        </label>
        <Textarea
          id={textId}
          aria-invalid={issues.length > 0 || undefined}
          className="min-h-28 font-mono text-xs aria-[invalid=true]:border-destructive"
          value={section.text}
          placeholder={TEXT_PLACEHOLDERS[form.state.kind][section.format]}
          onChange={(event) => form.actions.setSectionText(section.runtimes, event.target.value)}
        />
        <FieldIssues issues={issues} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function KeyList({ keys }: { keys: readonly string[] }): ReactElement {
  return (
    <>
      {keys.map((key, index) => (
        <span key={key}>
          {index === 0 ? null : index === keys.length - 1 ? " and " : ", "}
          <code className="font-mono text-[11px]">{key}</code>
        </span>
      ))}
    </>
  );
}

/** The keys that a page writes: one sentence for the file of the page, one for each other file. */
function WrittenKeys({
  page,
  fields,
}: {
  page: string;
  fields: readonly OptionField[];
}): ReactElement {
  const here = fields.filter((field) => field.file === undefined).map((field) => field.key);
  const files = [...new Set(fields.flatMap((field) => (field.file ? [field.file] : [])))];
  return (
    <>
      {here.length > 0 ? (
        <span>
          {page} writes <KeyList keys={here} />.{" "}
        </span>
      ) : null}
      {files.map((file) => (
        <span key={file}>
          {page} {here.length > 0 ? "also writes" : "writes"}{" "}
          <KeyList keys={fields.filter((field) => field.file === file).map((field) => field.key)} />{" "}
          in <code className="font-mono text-[11px]">{file}</code>.{" "}
        </span>
      ))}
    </>
  );
}

const pathLabel = (kind: AgentAssetKind, isNew: boolean) => {
  if (kind === "mcp_server") return isNew ? "Adds an entry to " : "Entry in ";
  return isNew ? "New file: " : "File: ";
};

/** The heading of a runtime page: the runtime, its file, and what the other pages write in it. */
function RuntimePageHeader({
  section,
  runtimeKind,
  form,
  written,
  kept,
}: RuntimePageProps & {
  written: ReadonlyArray<{ page: string; fields: OptionField[] }>;
  kept: readonly OptionField[];
}): ReactElement {
  const sharing = section.runtimes.filter((reader) => reader !== runtimeKind);
  return (
    <header className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-4" />
          {runtimeLabel(runtimeKind)}
        </h3>
        {sharing.length > 0 ? (
          <Badge variant="outline" className="font-normal">
            File shared with {runtimeList(sharing)}
          </Badge>
        ) : null}
      </div>
      {section.path ? (
        <p className="truncate font-mono text-xs text-muted-foreground" title={section.path}>
          <span className="font-sans">{pathLabel(form.state.kind, section.isNew)}</span>
          {displayPath(section.path)}
        </p>
      ) : null}
      {written.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {written.map(({ page, fields }) => (
            <WrittenKeys key={page} page={page} fields={fields} />
          ))}
        </p>
      ) : null}
      {kept.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          A save keeps <KeyList keys={kept.map((field) => field.key)} /> as it is.
        </p>
      ) : null}
      {section.gitTracked ? (
        <p className="text-xs text-warning-surface-foreground">{TRACKED_FILE_NOTICE}</p>
      ) : null}
    </header>
  );
}

/** The parts of the form that write fields of the file, in the order of the pages. */
const WRITING_PAGES: ReadonlyArray<{ page: string; setBy: readonly AgentAssetFormField[] }> = [
  { page: "General", setBy: ["name", "description", "invocation", "connection"] },
  { page: "Instructions", setBy: ["instructions"] },
  { page: "Model", setBy: ["model"] },
];

/**
 * The page of one runtime: its file, its model for a subagent, the options that it reads in its
 * file in cards, then the text of the other fields.
 */
export function RuntimePage(
  props: RuntimePageProps & {
    model?: ReactNode;
    modelResource: RuntimeModelCatalogResource | null;
  },
): ReactElement {
  const { form, section, runtimeKind, model, modelResource } = props;
  const catalog = modelResource?.catalog ?? null;
  const { options, textOnly, setByForm } = useRuntimeFields(props);
  const picksModel = options.some((field) => field.models);
  // Only an option that picks a model needs the models of the catalog.
  const models = useMemo(
    () => (picksModel ? modelOptions(runtimeKind, catalog) : NO_MODELS),
    [picksModel, runtimeKind, catalog],
  );
  const written = WRITING_PAGES.flatMap(({ page, setBy }) => {
    const fields = setByForm.filter(
      (field) => !field.deprecated && field.setBy !== undefined && setBy.includes(field.setBy),
    );
    return fields.length > 0 ? [{ page, fields }] : [];
  });
  const kept = section.isNew ? [] : setByForm.filter((field) => field.setBy === "kept");
  const sections = optionSections(options);
  return (
    <div className="@container flex flex-col gap-6">
      <RuntimePageHeader {...props} written={written} kept={kept} />
      {model}
      {sections.map((group) => {
        const file = group.fields[0]?.file;
        const oneFile = group.fields.every((field) => field.file === file);
        return (
          <OptionGroup
            key={group.title ?? ""}
            title={group.title ?? "Options"}
            subtitle={
              file && oneFile ? (
                <>
                  In <code className="font-mono text-[11px]">{file}</code>, read only by{" "}
                  {runtimeLabel(runtimeKind)}
                </>
              ) : undefined
            }
          >
            {group.fields.map((field) => (
              <OptionRow
                key={field.key}
                field={field}
                // A new file gets the value that OpenDucktor writes in it.
                fallback={
                  section.isNew && field.newFileValue ? field.newFileValue : optionDefault(field)
                }
                inactive={
                  field.requires !== undefined &&
                  section.options[field.requires.key] !== field.requires.value
                }
                models={models}
                modelResource={field.models ? modelResource : null}
                runtimeKind={runtimeKind}
                runtimes={section.runtimes}
                value={section.options[field.key]}
                setOption={form.actions.setOption}
              />
            ))}
          </OptionGroup>
        );
      })}
      {sections.length === 0 ? (
        <p className="rounded-md border border-dashed border-muted-foreground/40 px-4 py-6 text-center text-sm text-muted-foreground">
          {runtimeLabel(runtimeKind)} reads no other option in this file.
        </p>
      ) : null}
      <OtherFieldsCard {...props} textOnly={textOnly} />
    </div>
  );
}
