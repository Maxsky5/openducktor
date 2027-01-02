import {
  type AgentAssetSkillInvocation,
  agentAssetSkillInvocationValues,
  type RuntimeKind,
} from "@openducktor/contracts";
import { TriangleAlert } from "lucide-react";
import { type ReactElement, type ReactNode, useId } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { OptionCard, OptionCardMark } from "@/components/ui/option-card";
import { RadioGroup } from "@/components/ui/radio-group";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { cn } from "@/lib/utils";
import { FieldIssues, type SectionProps } from "./agent-asset-form-sections";
import {
  displayPath,
  LEVEL_LABELS,
  runtimeLabel,
  runtimeList,
  WORKTREE_RULE,
} from "./agent-asset-labels";
import { useAgentAssetScope } from "./agent-asset-scope";

const LEVELS = ["user", "repository"] as const;
const TRANSPORTS = ["stdio", "remote"] as const;

/** The height and the alignment of a choice card. A card with a hint has two lines. */
const cardLayout = (hint: ReactNode) => (hint ? "min-h-14 items-start" : "min-h-11 items-center");

/** The control of a choice card, on the first line of its text. */
const markOffset = (hint: ReactNode) => (hint ? "mt-0.5" : null);

/** The title and the hint of a choice card. `dimmed` dims the title of an unavailable card. */
function ChoiceText({
  title,
  hint,
  dimmed,
}: {
  title: ReactNode;
  hint: ReactNode;
  dimmed: string;
}): ReactElement {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className={cn("flex items-center gap-1.5 text-sm font-medium", dimmed)}>{title}</span>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </span>
  );
}

function ChoiceCard({
  value,
  title,
  hint,
  disabled,
}: {
  value: string;
  title: string;
  hint?: ReactNode;
  disabled?: boolean;
}): ReactElement {
  return (
    <OptionCard
      value={value}
      disabled={disabled}
      className={cn(
        "flex gap-2.5 bg-card px-3 py-2 disabled:border-dashed disabled:opacity-100",
        cardLayout(hint),
      )}
    >
      <OptionCardMark className={cn("group-disabled:opacity-50", markOffset(hint))} />
      <ChoiceText title={title} hint={hint} dimmed="group-disabled:opacity-60" />
    </OptionCard>
  );
}

function RuntimeCard({
  id,
  runtimeKind,
  checked,
  disabled,
  hint,
  onCheckedChange,
}: {
  id: string;
  runtimeKind: RuntimeKind;
  checked: boolean;
  disabled: boolean;
  hint: ReactNode;
  onCheckedChange: (checked: boolean) => void;
}): ReactElement {
  return (
    <label
      htmlFor={id}
      className={cn(
        "group/card flex min-w-0 cursor-pointer gap-2.5 rounded-lg border border-input bg-card px-3 py-2 transition-colors hover:border-option-hover-border has-[[data-state=checked]]:border-primary-emphasis has-[:disabled]:cursor-not-allowed has-[:disabled]:border-dashed has-[:disabled]:hover:border-input",
        cardLayout(hint),
      )}
    >
      <span className={cn("flex group-has-[:disabled]/card:opacity-50", markOffset(hint))}>
        <Checkbox
          id={id}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(next) => onCheckedChange(next === true)}
        />
      </span>
      <ChoiceText
        title={
          <>
            <AgentRuntimeIcon runtimeKind={runtimeKind} className="size-3.5" />
            {runtimeLabel(runtimeKind)}
          </>
        }
        hint={hint}
        dimmed="group-has-[:disabled]/card:opacity-60"
      />
    </label>
  );
}

export function LevelSummary({ form }: SectionProps): ReactElement {
  const { level } = form.state;
  const { workspaceName } = form.meta;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium">Level</span>
      <p className="text-sm">
        {LEVEL_LABELS[level]}
        {level === "repository" && workspaceName ? ` · ${workspaceName}` : null}
      </p>
      <p className="text-xs text-muted-foreground">A copy keeps the level it was created at.</p>
      {level === "repository" ? (
        <p className="text-xs text-muted-foreground">{WORKTREE_RULE}</p>
      ) : null}
    </div>
  );
}

/** The level of a new copy. Without a repository, the user level is the only one. */
export function LevelChoice({ form }: SectionProps): ReactElement | null {
  const { checkout } = useAgentAssetScope();
  const { level } = form.state;
  const { workspaceName } = form.meta;
  const hints = {
    user: "Every workspace",
    repository: workspaceName ? `Only ${workspaceName}` : "Open a workspace first",
  } satisfies Record<(typeof LEVELS)[number], string>;
  if (checkout && !hasRepository(checkout)) return null;
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Level</legend>
      <RadioGroup
        className="grid grid-cols-2 gap-2"
        value={level}
        onValueChange={(value) => {
          const next = LEVELS.find((item) => item === value);
          if (next) form.actions.setLevel(next);
        }}
      >
        {LEVELS.map((item) => (
          <ChoiceCard
            key={item}
            value={item}
            disabled={item === "repository" && workspaceName === null}
            title={LEVEL_LABELS[item]}
            hint={hints[item]}
          />
        ))}
      </RadioGroup>
      {level === "repository" ? (
        <p className="text-xs text-muted-foreground">{WORKTREE_RULE}</p>
      ) : null}
    </fieldset>
  );
}

export function RuntimeSection({ form }: SectionProps): ReactElement {
  const id = useId();
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Runtimes</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
        {form.meta.targets.runtimes.map((runtimeKind) => {
          const choice = form.meta.runtimeChoice(runtimeKind);
          return (
            <RuntimeCard
              key={runtimeKind}
              id={`${id}-${runtimeKind}`}
              runtimeKind={runtimeKind}
              checked={choice.checked}
              disabled={choice.disabled}
              hint={choice.hint}
              onCheckedChange={(checked) => form.actions.toggleRuntime(runtimeKind, checked)}
            />
          );
        })}
      </div>
      {form.meta.sharedNewFiles.map((group) => {
        const path = form.meta.sections.find((section) =>
          section.runtimes.includes(group[0] ?? "claude"),
        )?.path;
        return (
          <p key={group.join()} className="text-xs text-muted-foreground">
            {runtimeList(group)} share one file
            {path ? (
              <>
                : <code className="font-mono text-[11px]">{displayPath(path)}</code>
              </>
            ) : null}
            .
          </p>
        );
      })}
      {form.state.mode === "edit" ? (
        <p className="text-xs text-muted-foreground">
          An unchecked runtime keeps its copy as it is. Delete a copy from the list.
        </p>
      ) : null}
      <FieldIssues issues={form.meta.issuesFor("runtimes")} />
    </fieldset>
  );
}

const TRANSPORT_CHOICES = {
  stdio: { title: "Local command", hint: "Runs a program on this machine" },
  remote: { title: "Remote URL", hint: "Connects to an HTTP server" },
} satisfies Record<(typeof TRANSPORTS)[number], { title: string; hint: string }>;

export function TransportChoice({ form }: SectionProps): ReactElement {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Transport</legend>
      <RadioGroup
        className="grid grid-cols-2 gap-2"
        value={form.state.transport}
        onValueChange={(value) => {
          const transport = TRANSPORTS.find((item) => item === value);
          if (transport) form.actions.setTransport(transport);
        }}
      >
        {TRANSPORTS.map((transport) => (
          <ChoiceCard
            key={transport}
            value={transport}
            title={TRANSPORT_CHOICES[transport].title}
            hint={TRANSPORT_CHOICES[transport].hint}
          />
        ))}
      </RadioGroup>
      <FieldIssues issues={form.meta.issuesFor("transport")} />
    </fieldset>
  );
}

const INVOCATION_TITLES = {
  agent_and_user: "The agent and you",
  user_only: "Only you",
  agent_only: "Only the agent",
} satisfies Record<AgentAssetSkillInvocation, string>;

const NO_MENU_SETTING: readonly RuntimeKind[] = ["codex", "opencode"];

export function SkillInvocationChoice({ form }: SectionProps): ReactElement {
  const { invocation, runtimes } = form.state;
  const ignored = runtimes.filter((runtimeKind) => NO_MENU_SETTING.includes(runtimeKind));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium">Who can trigger it</legend>
      <RadioGroup
        className="grid grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-2"
        value={invocation}
        onValueChange={(value) => {
          const next = agentAssetSkillInvocationValues.find((item) => item === value);
          if (next) form.actions.setInvocation(next);
        }}
      >
        {agentAssetSkillInvocationValues.map((value) => (
          <ChoiceCard key={value} value={value} title={INVOCATION_TITLES[value]} />
        ))}
      </RadioGroup>
      {invocation === "agent_only" && ignored.length > 0 ? (
        <p className="flex items-start gap-1.5 text-xs text-warning-surface-foreground">
          <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning-accent" aria-hidden />
          <span>
            {runtimeList(ignored)} {ignored.length > 1 ? "have" : "has"} no setting for this, so you
            can still trigger the skill there.
          </span>
        </p>
      ) : null}
      <FieldIssues issues={form.meta.issuesFor("invocation")} />
    </fieldset>
  );
}
