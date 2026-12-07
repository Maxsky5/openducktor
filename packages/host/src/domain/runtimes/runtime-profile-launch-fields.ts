import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type RuntimeProfileSettings,
  type RuntimeProfileVariable,
  type RuntimeProfileVariableInput,
} from "@openducktor/contracts";
import {
  RUNTIME_PROFILE_RULES,
  validateRuntimeProfileArguments,
  validateRuntimeProfileEnvironment,
} from "@openducktor/core";
import { HostValidationError } from "../../effect/host-errors";
import {
  sanitizeChildProcessEnvironment,
  setEnvironmentVariable,
} from "./child-process-environment";
import type { SecretRedactor } from "./secret-redaction";

export type ProfileNonSecretLaunch = {
  readonly env: NodeJS.ProcessEnv;
  readonly arguments: readonly string[];
  readonly loginFolder: string | null;
};

export type RuntimeProfileLaunchSettings = ProfileNonSecretLaunch & {
  readonly profile: RuntimeProfileSettings;
  readonly redact: SecretRedactor;
};

export const formatRuntimeProfileLabel = (
  profile: Pick<RuntimeProfileSettings, "runtimeKind" | "name">,
): string => {
  const harnessLabel = RUNTIME_DESCRIPTORS_BY_KIND[profile.runtimeKind].label;
  return profile.name === harnessLabel ? harnessLabel : `${harnessLabel} (${profile.name})`;
};

export const checkRuntimeProfileKindMatch = (
  profile: Pick<RuntimeProfileSettings, "runtimeKind" | "name">,
  expectedKind: RuntimeKind,
  field = "runtimeProfileId",
): HostValidationError | null =>
  profile.runtimeKind === expectedKind
    ? null
    : new HostValidationError({
        field,
        message: `Runtime profile "${profile.name}" belongs to ${profile.runtimeKind}, not ${expectedKind}.`,
      });

const formatRuntimeProfileSignInStep = (
  runtimeKind: RuntimeKind,
  loginFolder: string | null,
): string | null => {
  const folder = loginFolder?.trim() || null;
  switch (runtimeKind) {
    case "claude":
      return folder
        ? `Sign in with \`CLAUDE_CONFIG_DIR="${folder}" claude auth login\`.`
        : "Sign in with `claude auth login`.";
    case "codex":
      return folder
        ? `Sign in with \`CODEX_HOME="${folder}" codex login\`.`
        : "Sign in with `codex login`.";
    default:
      return null;
  }
};

export const formatRuntimeProfileAuthErrorMessage = (
  runtimeKind: RuntimeKind,
  profileLabel: string,
  loginFolder: string | null,
  detail?: string | null,
): string => {
  const step = formatRuntimeProfileSignInStep(runtimeKind, loginFolder);
  const base = `${profileLabel} is not signed in or its credentials were rejected.${step ? ` ${step}` : ""}`;
  const trimmed = detail?.trim();
  return trimmed ? `${base} (${trimmed})` : base;
};

export const normalizeLoginFolder = (value: string | null): string | null => {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const isAbsoluteDirectoryPath = (value: string): boolean =>
  value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");

export const validateRuntimeProfileLaunchFields = (profile: {
  readonly runtimeKind: RuntimeKind;
  readonly environment?:
    | readonly (RuntimeProfileVariable | RuntimeProfileVariableInput)[]
    | undefined;
  readonly arguments?: readonly string[] | undefined;
  readonly label: string;
}): {
  readonly field: "runtimeProfiles.environment" | "runtimeProfiles.arguments";
  readonly message: string;
} | null => {
  const envError = validateRuntimeProfileEnvironment(
    profile.runtimeKind,
    profile.environment ?? [],
    profile.label,
  );
  if (envError) return { field: "runtimeProfiles.environment", message: envError };
  const argsError = validateRuntimeProfileArguments(
    profile.runtimeKind,
    profile.arguments ?? [],
    profile.label,
  );
  return argsError ? { field: "runtimeProfiles.arguments", message: argsError } : null;
};

/**
 * Builds child-process environment and arguments for a profile without reading or injecting any
 * secret variables. Used for executable checks, version probes, and as the base of full launches.
 */
export const buildProfileNonSecretLaunch = (
  baseEnv: NodeJS.ProcessEnv,
  input: {
    readonly runtimeKind: RuntimeKind;
    readonly loginFolder?: string | null | undefined;
    readonly arguments?: readonly string[] | undefined;
    readonly environment?:
      | readonly (RuntimeProfileVariable | RuntimeProfileVariableInput)[]
      | undefined;
  },
  platform: NodeJS.Platform = process.platform,
): ProfileNonSecretLaunch => {
  const env = sanitizeChildProcessEnvironment(baseEnv, platform);
  for (const entry of input.environment ?? []) {
    if (!entry.secret) {
      setEnvironmentVariable(env, entry.name, entry.value, platform);
    }
  }
  const loginFolderVar = RUNTIME_PROFILE_RULES[input.runtimeKind].loginFolderVariable;
  const loginFolder = normalizeLoginFolder(input.loginFolder ?? null);
  if (loginFolderVar && loginFolder !== null) {
    setEnvironmentVariable(env, loginFolderVar, loginFolder, platform);
  }
  return {
    env,
    arguments: [...(input.arguments ?? [])],
    loginFolder,
  };
};
