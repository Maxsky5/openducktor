const HOST_CONTROL_ENV_NAMES = [
  "ODT_WORKSPACE_ID",
  "ODT_HOST_URL",
  "ODT_HOST_TOKEN",
  "ODT_HOST_TOKEN_FILE",
  "ODT_FORBID_WORKSPACE_ID_INPUT",
  "ODT_ALLOWED_TOOLS",
  "ODT_RUNTIME_KIND",
  "ODT_RUNTIME_SESSION_ID",
  "ODT_RUNTIME_CALLER_BINDING_ID",
  "VITE_ODT_BROWSER_BACKEND_URL",
  "VITE_ODT_BROWSER_AUTH_TOKEN",
  "OPENDUCKTOR_CONTROL_TOKEN",
  "OPENDUCKTOR_APP_TOKEN",
] as const;

export const isPathKey = (key: string): boolean => key.toLowerCase() === "path";

export const pathEnvironmentKey = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string => {
  if (platform !== "win32") {
    return "PATH";
  }

  return (
    Object.keys(env).find((key) => key === "PATH") ??
    Object.keys(env).find((key) => key === "Path") ??
    Object.keys(env).find(isPathKey) ??
    "Path"
  );
};

export const normalizeProcessEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => {
  const next = { ...env };
  if (platform !== "win32") {
    return next;
  }

  const pathKey = pathEnvironmentKey(env, platform);
  const pathValue = env[pathKey];
  for (const key of Object.keys(next)) {
    if (isPathKey(key)) {
      delete next[key];
    }
  }
  if (pathValue !== undefined) {
    next.Path = pathValue;
  }
  return next;
};

export const deleteEnvironmentVariable = (
  env: NodeJS.ProcessEnv,
  name: string,
  platform: NodeJS.Platform = process.platform,
): void => {
  if (platform !== "win32") {
    delete env[name];
    return;
  }
  const target = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === target) {
      delete env[key];
    }
  }
};

export const setEnvironmentVariable = (
  env: NodeJS.ProcessEnv,
  name: string,
  value: string,
  platform: NodeJS.Platform = process.platform,
): void => {
  deleteEnvironmentVariable(env, name, platform);
  env[name] = value;
};

export const sanitizeChildProcessEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv => {
  const next = normalizeProcessEnvironment(env, platform);
  const controlNames = new Set<string>(HOST_CONTROL_ENV_NAMES);
  for (const name of Object.keys(next)) {
    const comparableName = platform === "win32" ? name.toUpperCase() : name;
    if (controlNames.has(comparableName)) {
      delete next[name];
    }
  }
  return next;
};
