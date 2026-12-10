import { errorMessage } from "../../effect/host-errors";
import { admitConfigDirScope, resolveOpenDucktorBaseDir } from "../openducktor-config-dir";

// Runs in its own process: an admission lasts for the whole process.
const attempt = (run: () => string | void): string | null => {
  try {
    return run() ?? null;
  } catch (cause) {
    return errorMessage(cause);
  }
};

const result = {
  beforeAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
  developmentAdmission: attempt(() => admitConfigDirScope("dev", false, {})),
  afterDevelopmentAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
  productionAdmission: attempt(() => admitConfigDirScope("production", false, {})),
  afterProductionAdmission: attempt(() => resolveOpenDucktorBaseDir("production", {})),
};
console.log(JSON.stringify(result));
