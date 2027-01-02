import {
  GOAL_SLASH_COMMAND,
  isManualSessionCompactionSlashCommand,
  type ReusablePrompt,
  RUNTIME_DESCRIPTORS_BY_KIND,
} from "@openducktor/contracts";
import {
  type AgentRuntimeCatalog,
  type AgentSlashCommand,
  type AgentSlashCommandCatalog,
  RESERVED_SYSTEM_SLASH_COMMAND_TRIGGERS,
} from "@openducktor/core";
import { SideChatContext, type SideChatScope } from "../../side-chats";
import { use, useMemo } from "react";
import { toReusablePromptSlashCommand } from "../../send/agent-chat-reusable-prompts";
import type { ChatComposerPromptInputRuntime } from "./chat-composer-prompt-input-runtime";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import { useChatComposerCatalogSurface } from "./use-chat-composer-catalog-surface";

const EMPTY_SLASH_COMMAND_CATALOG: AgentSlashCommandCatalog = { commands: [] };

const SIDE_COMMAND: AgentSlashCommand = {
  id: "system:side",
  trigger: "side",
  title: "Side chat",
  description: "Side chat",
  source: "system",
  hints: ["<question>"],
};

/**
 * Merges the menu commands. `/compact` comes from the runtime catalog and `/goal` from the
 * composer, so `systemSlashCommands` holds OpenDucktor commands that no runtime catalog lists.
 * A runtime command keeps a reserved trigger only when OpenDucktor does not run that trigger for
 * the runtime. Reusable prompts never use a reserved trigger.
 */
export const mergeSlashCommands = (
  runtimeSlashCommands: AgentSlashCommand[],
  reusablePromptSlashCommands: AgentSlashCommand[],
  systemSlashCommands: AgentSlashCommand[],
  openDucktorTriggers: ReadonlySet<string>,
): AgentSlashCommand[] => {
  const isReserved = (command: AgentSlashCommand) =>
    RESERVED_SYSTEM_SLASH_COMMAND_TRIGGERS.has(command.trigger.toLowerCase());
  const systemCommands = [
    ...runtimeSlashCommands.filter(isManualSessionCompactionSlashCommand),
    ...systemSlashCommands,
  ];
  const reusablePromptTriggers = new Set(
    reusablePromptSlashCommands
      .filter((command) => !isReserved(command))
      .map((command) => command.trigger.toLowerCase()),
  );
  return [
    ...systemCommands,
    ...runtimeSlashCommands.filter(
      (command) =>
        !isManualSessionCompactionSlashCommand(command) &&
        !openDucktorTriggers.has(command.trigger.toLowerCase()) &&
        !reusablePromptTriggers.has(command.trigger.toLowerCase()),
    ),
    ...reusablePromptSlashCommands.filter((command) => !isReserved(command)),
  ];
};

/**
 * The reserved triggers that OpenDucktor runs for the runtime of a composer: `/goal` when the
 * runtime has native goals, and `/compact` when its catalog lists the OpenDucktor command. The
 * scope of the composer does not change them.
 */
const openDucktorTriggersOf = (
  goalsAvailable: boolean,
  catalogCommands: readonly AgentSlashCommand[],
): ReadonlySet<string> =>
  new Set([
    "side",
    ...(goalsAvailable ? [GOAL_SLASH_COMMAND.trigger] : []),
    ...catalogCommands
      .filter(isManualSessionCompactionSlashCommand)
      .map((command) => command.trigger.toLowerCase()),
  ]);

/**
 * The `/goal` entry of the menu, with only the actions that the composer can run. A new session has
 * no goal to change, so its composer only sets one.
 */
const goalCommandFor = (
  scope: "session" | "repo",
  supportsPauseResume: boolean,
): AgentSlashCommand => {
  if (scope === "repo") return { ...GOAL_SLASH_COMMAND, hints: ["<objective>"] };
  return {
    ...GOAL_SLASH_COMMAND,
    hints: supportsPauseResume ? [...GOAL_SLASH_COMMAND.hints] : ["<objective> | clear"],
  };
};

export const filterSlashCommandsForComposerScope = (
  commands: AgentSlashCommand[],
  scope: "session" | "repo",
): AgentSlashCommand[] =>
  scope === "session"
    ? commands
    : commands.filter((command) => !isManualSessionCompactionSlashCommand(command));

export const useChatComposerSlashCommands = ({
  promptInputRuntime,
  runtimeSupportsSlashCommands,
  reusablePrompts,
  loadRuntimeCatalog,
  goalsAvailable,
  sideChats,
}: {
  sideChats?: SideChatScope | undefined;
  promptInputRuntime: ChatComposerPromptInputRuntime;
  runtimeSupportsSlashCommands: boolean;
  reusablePrompts: ReusablePrompt[];
  loadRuntimeCatalog: (runtimeRef: RuntimeCatalogRef) => Promise<AgentRuntimeCatalog>;
  /**
   * The runtime has native goals, so the composer lists `/goal`. A new session draft uses it to
   * start the session with a goal.
   */
  goalsAvailable: boolean;
}) => {
  const context = use(SideChatContext);
  const scope = sideChats ?? context;
  const literalPrompt = scope?.kind === "delegated";
  const sideAvailable = scope?.kind === "parent" && scope.blockedReason === null;
  const readsCatalog = !literalPrompt && runtimeSupportsSlashCommands;
  const { catalog, error, isLoading, isMcpPromptsLoading, retry } = useChatComposerCatalogSurface({
    promptInputRuntime,
    supports: readsCatalog,
    loadRuntimeCatalog,
    selectSurface: (runtimeCatalog) => runtimeCatalog?.slashCommands,
    emptyCatalog: EMPTY_SLASH_COMMAND_CATALOG,
  });
  const reusablePromptSlashCommands = useMemo(
    () => reusablePrompts.map(toReusablePromptSlashCommand),
    [reusablePrompts],
  );
  const runtimeSlashCommands = useMemo(
    () =>
      promptInputRuntime.state === "available"
        ? filterSlashCommandsForComposerScope(catalog.commands, promptInputRuntime.scope)
        : [],
    [promptInputRuntime, catalog.commands],
  );
  const openDucktorTriggers = useMemo(
    () => openDucktorTriggersOf(goalsAvailable, catalog.commands),
    [goalsAvailable, catalog.commands],
  );
  const goalCommand = useMemo(
    () =>
      goalsAvailable && promptInputRuntime.state === "available"
        ? goalCommandFor(
            promptInputRuntime.scope,
            RUNTIME_DESCRIPTORS_BY_KIND[promptInputRuntime.runtimeRef.runtimeKind].capabilities
              .goals.supportsPauseResume,
          )
        : null,
    [goalsAvailable, promptInputRuntime],
  );
  const slashCommands = useMemo(
    () =>
      mergeSlashCommands(
        runtimeSlashCommands,
        reusablePromptSlashCommands,
        [...(goalCommand ? [goalCommand] : []), ...(sideAvailable ? [SIDE_COMMAND] : [])],
        openDucktorTriggers,
      ),
    [
      reusablePromptSlashCommands,
      runtimeSlashCommands,
      goalCommand,
      openDucktorTriggers,
      sideAvailable,
    ],
  );
  // Other surfaces read the same catalog, so an unsupported surface can still see its read.
  const promptsLoading = readsCatalog && isMcpPromptsLoading;
  const supportsSlashCommands =
    !literalPrompt && (runtimeSupportsSlashCommands || slashCommands.length > 0);

  // A chat composer reads these values, so they keep their identity while they hold.
  return useMemo(
    () => ({
      supportsSlashCommands,
      slashCommands,
      slashCommandsError: error,
      isSlashCommandsLoading: isLoading || promptsLoading,
      isMcpPromptsLoading: promptsLoading,
      retrySlashCommands: retry,
    }),
    [error, isLoading, promptsLoading, retry, slashCommands, supportsSlashCommands],
  ) satisfies {
    supportsSlashCommands: boolean;
    slashCommands: AgentSlashCommandCatalog["commands"];
    slashCommandsError: string | null;
    isSlashCommandsLoading: boolean;
    /** The lists show, and only prompts of MCP servers still load. */
    isMcpPromptsLoading: boolean;
    retrySlashCommands: (() => void) | null;
  };
};
