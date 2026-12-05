import {
  type AgentAssetDraft,
  type AgentAssetIssue,
  RESERVED_AGENT_ASSET_MCP_NAME,
} from "@openducktor/contracts";

/** An HTTP header field name: an RFC 9110 token. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const ENV_NAME = /^[^\s=\p{Cc}]+$/u;

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const issue = (field: AgentAssetIssue["field"], message: string): AgentAssetIssue => ({
  runtimeKind: null,
  field,
  message,
});

const duplicateKeys = (
  entries: ReadonlyArray<{ key: string }>,
  fold: (key: string) => string = (key) => key,
) => {
  const seen = new Set<string>();
  return entries.filter(({ key }) => {
    const folded = fold(key);
    if (seen.has(folded)) return true;
    seen.add(folded);
    return false;
  });
};

const isHttpUrl = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

export const validateAgentAssetDraft = (draft: AgentAssetDraft): AgentAssetIssue[] => {
  const issues: AgentAssetIssue[] = [];
  const parts = draft.kind === "subagent" ? draft.name.split("/") : [draft.name];
  if (parts.some((part) => !SAFE_NAME.test(part) || part.endsWith("."))) {
    issues.push(
      issue(
        "name",
        draft.kind === "subagent"
          ? "Use letters, digits, dots, hyphens, and underscores, and a slash between folders. Start each part with a letter or a digit."
          : "Use letters, digits, dots, hyphens, and underscores. Start with a letter or a digit.",
      ),
    );
  }
  if (draft.kind !== "mcp_server") {
    if (draft.description.trim() === "") {
      issues.push(issue("description", "Write a description. The runtimes show it to the model."));
    }
    return issues;
  }
  if (draft.name.toLowerCase() === RESERVED_AGENT_ASSET_MCP_NAME) {
    issues.push(
      issue(
        "name",
        `OpenDucktor reserves the name ${RESERVED_AGENT_ASSET_MCP_NAME} for its own MCP server. Choose another name.`,
      ),
    );
  }
  if (draft.transport === "stdio" && draft.command.trim() === "") {
    issues.push(issue("command", "Enter the command that starts the MCP server."));
  }
  if (draft.transport === "remote" && !isHttpUrl(draft.url)) {
    issues.push(issue("url", "Enter an http or https URL."));
  }
  const named = (entries: typeof draft.env) => entries.filter(({ key }) => key !== "");
  for (const [field, entries] of [
    ["env", draft.env],
    ["headers", draft.headers],
  ] as const) {
    if (entries.length > named(entries).length) {
      issues.push(issue(field, "Enter a name for each value, or remove the row."));
    }
  }
  for (const duplicate of duplicateKeys(named(draft.env))) {
    issues.push(issue("env", `${duplicate.key} is set more than once.`));
  }
  for (const duplicate of duplicateKeys(named(draft.headers), (key) => key.toLowerCase())) {
    issues.push(
      issue("headers", `${duplicate.key} is set more than once. Header names ignore case.`),
    );
  }
  for (const { key } of named(draft.env)) {
    if (!ENV_NAME.test(key)) {
      issues.push(
        issue("env", `${key} is not a valid environment variable name. Use no spaces and no =.`),
      );
    }
  }
  for (const { key } of named(draft.headers)) {
    if (!HEADER_NAME.test(key)) {
      issues.push(
        issue(
          "headers",
          `${key} is not a valid HTTP header name. Use letters, digits, and - only.`,
        ),
      );
    }
  }
  return issues;
};
