import {
  methods,
  type NewSessionResponse,
  type PromptResponse,
  type NewSessionRequest,
  type PromptRequest,
} from "@agentclientprotocol/sdk/unstable";
import { Effect } from "effect";
import { withTimeout } from "../infrastructure/with-timeout";
import {
  spawnAntigravityAcp,
  stopAntigravityAcp,
} from "../adapters/antigravity/antigravity-acp-process";
import { AntigravityAgentConnection } from "../adapters/antigravity/antigravity-agent-connection";
import { verifyAntigravityAcp } from "../adapters/antigravity/antigravity-executable-probe";
import {
  ANTIGRAVITY_CLIENT_CAPABILITIES,
  antigravitySessionMeta,
} from "../adapters/antigravity/antigravity-native-contract";
import { setAntigravityNativeModel } from "../adapters/antigravity/antigravity-session-model";
import {
  ODT_MCP_SERVER_NAME,
  toClaudeOdtToolId,
  toOpencodeExposedOdtToolIds,
} from "@openducktor/contracts";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentModelDescriptor } from "@openducktor/contracts";
import type { RuntimeTask } from "@openducktor/mcp-server/src/evals/native";
import { buildClaudeAgentSdkBaseOptions } from "../adapters/claude/claude-agent-sdk-options";
import { toClaudeEffort } from "../adapters/claude/claude-effort";
import type { RuntimeProfileLaunchSettings } from "../domain/runtimes/runtime-profile-launch-fields";

type Input = RuntimeTask & {
  cwd: string;
  launch: RuntimeProfileLaunchSettings & { executablePath: string };
  model: AgentModelDescriptor;
  effort: string | undefined;
};
const timeout = 90_000;

async function runCommand(launch: Input["launch"], cwd: string, args: string[], env = launch.env) {
  const child = Bun.spawn([launch.executablePath, ...launch.arguments, ...args], {
    env,
    cwd,
    timeout,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (status !== 0)
    throw new Error(
      launch.profile.name +
        " failed (" +
        (child.signalCode ?? status) +
        "). " +
        err.trim().slice(-800),
    );
  return out.trim();
}

async function codex({ launch, cwd, model, effort, prompt, instructions, url }: Input) {
  return runCommand(launch, cwd, [
    "exec",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "--sandbox",
    "read-only",
    "--no-subagents",
    "--disable",
    "shell_tool",
    "--disable",
    "plugins",
    "--web-search",
    "disabled",
    "--model",
    model.modelId,
    ...(effort ? ["--effort", effort] : []),
    "-c",
    "developer_instructions=" + JSON.stringify(instructions),
    "-c",
    "mcp_servers.openducktor.url=" + JSON.stringify(url),
    "-c",
    "mcp_servers.openducktor.required=true",
    "-c",
    'mcp_servers.openducktor.default_tools_approval_mode="approve"',
    prompt,
  ]);
}

async function claude({ launch, cwd, model, effort, prompt, instructions, url, toolNames }: Input) {
  const abortController = new AbortController();

  const answer = query({
    prompt,
    options: {
      ...buildClaudeAgentSdkBaseOptions({
        claudeExecutablePath: launch.executablePath,
        cwd,
        processEnv: launch.env,
        profileArguments: launch.arguments,
        redact: launch.redact,
      }),
      abortController,
      model: model.modelId,
      ...(effort && { effort: toClaudeEffort(effort) }),
      systemPrompt: instructions,
      tools: [],
      skills: [],
      strictMcpConfig: true,
      mcpServers: { openducktor: { type: "http", url, alwaysLoad: true } },
      allowedTools: toolNames.map((name) => toClaudeOdtToolId(ODT_MCP_SERVER_NAME, name)),
      permissionMode: "dontAsk",
      settings: { disableAllHooks: true },
      persistSession: false,
      maxTurns: 6,
    },
  });
  const timer = setTimeout(() => abortController.abort(), timeout);
  try {
    for await (const message of answer) {
      if (message.type !== "result") continue;
      if (message.subtype === "success" && !message.is_error) return message.result;
      throw new Error(message.subtype === "success" ? message.result : message.errors.join(" "));
    }
    throw new Error("Claude returned no result.");
  } finally {
    clearTimeout(timer);
    answer.close();
  }
}

async function opencode({
  launch,
  cwd,
  model,
  effort,
  prompt,
  instructions,
  url,
  toolNames,
}: Input) {
  const config = {
    agent: {
      odteval: {
        mode: "primary",
        prompt: instructions,
        permission: {
          "*": "deny",
          ...Object.fromEntries(
            toolNames
              .flatMap((name) => toOpencodeExposedOdtToolIds(name))
              .map((name) => [name, "allow"]),
          ),
        },
      },
    },
    mcp: { openducktor: { type: "remote", url, oauth: false } },
  };
  const target = model.providerId + "/" + model.modelId + (effort ? "#" + effort : "");
  return runCommand(
    launch,
    cwd,
    ["run", "--standalone", "--archived", "--model", target, "--agent", "odteval", prompt],
    { ...launch.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) },
  );
}

async function antigravity({ launch, cwd, model, effort, prompt, instructions, url }: Input) {
  let answer = "";
  const acp = spawnAntigravityAcp({
    cwd,
    executablePath: launch.executablePath,
    env: launch.env,
    redact: launch.redact,
    handlers: {
      sessionUpdate: ({ update }) => {
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text")
          answer += update.content.text;
      },
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      createElicitation: async () => ({ action: "cancel" }),
    },
  });
  const run = async () => {
    const fork = await Effect.runPromise(
      verifyAntigravityAcp(
        acp,
        launch.executablePath,
        process.env.npm_package_version ?? "0.0.0",
        ANTIGRAVITY_CLIENT_CAPABILITIES,
      ),
    );
    const connection = new AntigravityAgentConnection(launch.redact);
    connection.attach(acp.connection, fork);
    const agent = connection.agent();
    const mcpServers = [{ name: "openducktor", type: "http" as const, url, headers: [] }];
    const { sessionId } = await connection.request(() =>
      agent.request<NewSessionResponse, NewSessionRequest>(methods.agent.session.new, {
        cwd,
        mcpServers,
        _meta: antigravitySessionMeta(instructions, mcpServers),
      }),
    );
    await setAntigravityNativeModel(connection, sessionId, {
      modelId: model.modelId,
      ...(effort && { variant: effort }),
    });
    const result = await connection.request(() =>
      agent.request<PromptResponse, PromptRequest>(methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: "text", text: prompt }],
      }),
    );
    if (result.stopReason !== "end_turn")
      throw new Error("Antigravity stopped with " + result.stopReason);
    await agent.request(methods.agent.session.close, { sessionId });
    return answer;
  };
  try {
    return await withTimeout(run(), timeout, "Antigravity evaluation timed out.");
  } finally {
    await Effect.runPromise(stopAntigravityAcp(acp, "Antigravity evaluation"));
  }
}

const evaluators = { codex, claude, opencode, antigravity };

export async function runNative(input: Input) {
  const { launch } = input;
  const run = evaluators[launch.profile.runtimeKind];
  try {
    return launch.redact(await run(input));
  } catch (error) {
    throw new Error(launch.redact(error instanceof Error ? error.message : String(error)));
  }
}
