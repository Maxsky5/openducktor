import type { AgentAssetDraft } from "@openducktor/contracts";
import type {
  AgentAssetRecordContent,
  AgentAssetSecretValue,
  ResolvedAgentAssetDraft,
} from "../../ports/runtime-agent-asset-port";

type SecretSource = AgentAssetRecordContent | null | undefined;

const secretOf = (content: SecretSource, field: "env" | "headers", key: string) => {
  if (content?.kind !== "mcp_server") return null;
  return content[field].find((entry) => entry.key === key)?.value ?? null;
};

export const resolveCopySecrets = (
  draft: AgentAssetDraft,
  copies: { readonly updated: SecretSource; readonly edited: SecretSource },
  report: (field: "env" | "headers", message: string) => void,
): ResolvedAgentAssetDraft | null => {
  if (draft.kind !== "mcp_server") return draft;
  let failed = false;
  const resolve = (field: "env" | "headers") =>
    draft[field].map(({ key, value }): AgentAssetSecretValue => {
      if ("set" in value) return { key, value: value.set };
      const kept = secretOf(copies.updated, field, key) ?? secretOf(copies.edited, field, key);
      if (kept === null) {
        failed = true;
        report(field, `The saved value of ${key} is gone. Enter its value again.`);
        return { key, value: "" };
      }
      return { key, value: kept };
    });
  const env = resolve("env");
  const headers = resolve("headers");
  return failed ? null : { ...draft, env, headers };
};

export const secretValues = (draft: ResolvedAgentAssetDraft) =>
  draft.kind === "mcp_server" ? [...draft.env, ...draft.headers].map(({ value }) => value) : [];

const MIN_REDACTED_LENGTH = 4;

export const redact = (message: string, values: ReadonlyArray<string>) => {
  const secrets = values.filter((value) => value !== "");
  const long = secrets.filter((secret) => secret.length >= MIN_REDACTED_LENGTH);
  const cleaned = [...long]
    .sort((left, right) => right.length - left.length)
    .reduce((text, secret) => text.split(secret).join("•••"), message);
  const short = secrets.filter((secret) => secret.length < MIN_REDACTED_LENGTH);
  return short.some((secret) => cleaned.includes(secret))
    ? "OpenDucktor hides the native error because it can contain a secret value. Check the runtime and the host log, then try again."
    : cleaned;
};
