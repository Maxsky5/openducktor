import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../adapters/filesystem/filesystem-adapter";
import { createGitPortTestDouble } from "../../test-support/service-test-doubles";
import { requireCheckoutRoot } from "./workspace-checkout-service";

test("names a folder that does not exist on the runner", async () => {
  const folder = join(tmpdir(), `odt-missing-${randomUUID()}`);
  const git = createGitPortTestDouble({
    canonicalizePath: createFilesystemAdapter().canonicalize,
  });
  const result = await Effect.runPromise(Effect.result(requireCheckoutRoot(git, folder)));
  if (result._tag === "Success") throw new Error("A missing folder has no repository.");
  expect(result.failure.message).toBe(
    `The folder ${folder} does not exist on this runner. Check the path.`,
  );
});
