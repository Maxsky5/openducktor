import { homedir, userInfo } from "node:os";
import path from "node:path";
import { errorMessage } from "../../effect/host-errors";
import { resolveRunnerStorePath } from "../../adapters/sqlite/runner-store/sqlite-runner-store-connection";
import { resolveSqliteHostDatabasePath } from "../../infrastructure/sqlite/sqlite-host-database-path";
import { admitConfigDirScope, resolveOpenDucktorBaseDir } from "../openducktor-config-dir";

// Runs in its own process with a temp HOME: an admission lasts for the whole process.
const attempt = (run: () => string | void): string | null => {
  try {
    return run() ?? null;
  } catch (cause) {
    return errorMessage(cause);
  }
};
const homeRoot = path.join(homedir(), ".openducktor");
const accountRoot = path.join(userInfo().homedir, ".openducktor");

const result = {
  beforeAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
  accountRootBeforeAdmission: attempt(() =>
    resolveOpenDucktorBaseDir("test", { OPENDUCKTOR_CONFIG_DIR: accountRoot }),
  ),
  databaseBeforeAdmission: attempt(() => resolveSqliteHostDatabasePath(homeRoot)),
  runnerStoreBeforeAdmission: attempt(() => resolveRunnerStorePath(homeRoot)),
  developmentAdmission: attempt(() => admitConfigDirScope("dev", false, {})),
  afterDevelopmentAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
  productionAdmission: attempt(() => admitConfigDirScope("production", false, {})),
  afterProductionAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
  databaseAfterAdmission: attempt(() => resolveSqliteHostDatabasePath(homeRoot)),
  runnerStoreAfterAdmission: attempt(() => resolveRunnerStorePath(homeRoot)),
};
console.log(JSON.stringify(result));
