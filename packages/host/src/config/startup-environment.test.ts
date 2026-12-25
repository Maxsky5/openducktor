import { expect, test } from "bun:test";
import { createStartupEnvironment } from "./startup-environment";

test("keeps the startup variables without PATH", () => {
  const startupEnv = createStartupEnvironment(
    { PATH: "/gui/bin", XDG_CONFIG_HOME: "/xdg", OPENDUCKTOR_CONFIG_DIR: "~/config" },
    "/home/dev/config",
  );
  // @ts-expect-error A process start must read `readEnv`, which has the user PATH.
  const childEnv: NodeJS.ProcessEnv = startupEnv;

  expect(childEnv).not.toHaveProperty("PATH");
  expect(startupEnv).toMatchObject({
    XDG_CONFIG_HOME: "/xdg",
    OPENDUCKTOR_CONFIG_DIR: "/home/dev/config",
  });
});
