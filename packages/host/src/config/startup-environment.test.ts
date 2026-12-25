import { expect, test } from "bun:test";
import { createStartupEnvironment } from "./startup-environment";

test("keeps the startup variables without PATH", () => {
  const startupEnv = createStartupEnvironment(
    { PATH: "/gui/bin", CODEX_HOME: "/codex", OPENDUCKTOR_CONFIG_DIR: "~/config" },
    "/home/dev/config",
  );
  // @ts-expect-error A process start must read `readEnv`, which waits for the user PATH.
  const childEnv: NodeJS.ProcessEnv = startupEnv;

  expect(childEnv).not.toHaveProperty("PATH");
  expect(startupEnv).toMatchObject({
    CODEX_HOME: "/codex",
    OPENDUCKTOR_CONFIG_DIR: "/home/dev/config",
  });
});
