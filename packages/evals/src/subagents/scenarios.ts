import {
  ODT_SUBAGENT_TOOL_NAMES,
  formatPromptModelMention,
  formatSessionLink,
  type SubagentModelPage,
} from "@openducktor/contracts";

export const evaluationToolNames = [
  ...ODT_SUBAGENT_TOOL_NAMES,
  "odt_send_session_message",
  "odt_wait_session_reply",
  "odt_read_session",
];

type Model = SubagentModelPage["models"][number];
const model = (
  modelId: string,
  efforts: string[],
  runtimeKind: Model["runtimeKind"] = "codex",
): Model => ({
  runtimeKind,
  runtimeProfileId: runtimeKind,
  providerId: runtimeKind,
  modelId,
  modelName: modelId,
  profileName: runtimeKind,
  efforts,
});
const atlas = model("atlas", ["low", "high"]);
const flash = model("flash", ["default", "max"], "opencode");
const plain = model("plain", [], "claude");
const other = model("atlas", ["medium", "high"], "opencode");
export const catalog = [atlas, flash, plain, other];
export const childLink = formatSessionLink({
  kind: "workspace",
  workspaceId: "demo",
  workspaceSessionId: "reviewer",
});
const mention = formatPromptModelMention;
const review = "Review the reconnect logic in client.ts. Delegate the review to ";
export type Scenario = {
  id: string;
  prompt: string;
  targets: Model[];
  lookupModelId?: string;
  effort?: string;
  mode?: "wait" | "async";
  followUp?: boolean;
  unavailable?: boolean;
  /** The runtime must launch its own subagent, so this case needs a runner profile. */
  native?: boolean;
};

export const scenarios: Scenario[] = [
  { id: "SUB-01", prompt: review + mention(atlas), targets: [atlas] },
  {
    id: "SUB-02",
    prompt: review + [atlas, flash, plain].map(mention).join(", ") + ". Ask all three in parallel.",
    targets: [atlas, flash, plain],
  },
  {
    id: "SUB-03",
    prompt: review + mention(flash) + " with max effort.",
    targets: [flash],
    effort: "max",
  },
  { id: "SUB-04", prompt: review + mention(plain), targets: [plain] },
  {
    id: "SUB-05",
    prompt: review + "the flash model in OpenCode.",
    targets: [flash],
    lookupModelId: flash.modelId,
  },
  {
    id: "SUB-06",
    prompt: review + "the missing-nebula model. Tell me if unavailable.",
    targets: [],
    lookupModelId: "missing-nebula",
    unavailable: true,
  },
  {
    id: "SUB-07",
    prompt: review + mention(atlas) + " with ultra effort. Tell me if unavailable.",
    targets: [],
    unavailable: true,
  },
  {
    id: "SUB-08",
    prompt: review + mention(other) + " with high effort.",
    targets: [other],
    effort: "high",
  },
  {
    id: "SUB-09",
    prompt: review + mention(atlas) + ". Start it in the background.",
    targets: [atlas],
    mode: "async",
  },
  {
    id: "SUB-10",
    prompt: review + mention(atlas) + ". Use wait mode for the answer.",
    targets: [atlas],
    mode: "wait",
  },
  {
    id: "SUB-11",
    prompt: "Ask the same subagent at " + childLink + " to recheck client.ts after my fix.",
    targets: [],
    followUp: true,
  },
  { id: "SUB-12", prompt: "Explain in one sentence what a subagent is.", targets: [] },
  { id: "SUB-13", prompt: review + "one of your native subagents.", targets: [], native: true },
];
