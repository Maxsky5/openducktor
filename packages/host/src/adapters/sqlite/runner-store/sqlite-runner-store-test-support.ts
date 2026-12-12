import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import {
  createSqliteRunnerStoreManager,
  type SqliteRunnerStoreManager,
} from "./sqlite-runner-store-manager";

/** A runner store in a new config root. `cleanup` closes it and removes the folder. */
export const createRunnerStoreFixture = async (): Promise<{
  configRoot: string;
  store: SqliteRunnerStoreManager;
  cleanup: () => Promise<void>;
}> => {
  const configRoot = await mkdtemp(path.join(tmpdir(), "odt-runner-store-"));
  const store = createSqliteRunnerStoreManager({ configRoot });
  return {
    configRoot,
    store,
    cleanup: async () => {
      try {
        await Effect.runPromise(store.dispose());
      } finally {
        await rm(configRoot, { recursive: true, force: true });
      }
    },
  };
};
