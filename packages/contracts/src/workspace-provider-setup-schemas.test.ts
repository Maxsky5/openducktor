import { expect, test } from "bun:test";
import { cloneRepositoryListInputSchema } from "./workspace-provider-setup-schemas";

const accountId = "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11";

// The host reads the address from the saved account, so a client cannot redirect its credentials.
test.each([
  { provider: "github", hostname: "evil.example" },
  { provider: "gitlab", accountId: "alice" },
  { provider: "gitlab", accountId, instanceUrl: "https://evil.example" },
  { provider: "azure_devops", connectionId: accountId, organization: "contoso" },
])("a repository search refuses %o", (input) => {
  expect(cloneRepositoryListInputSchema.safeParse(input).success).toBe(false);
});
