import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  out: "./src/adapters/sqlite/drizzle-runner",
  schema: ["./src/adapters/sqlite/runner-store/sqlite-runner-store-schema.ts"],
});
