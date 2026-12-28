import { describe, expect, test } from "bun:test";
import type { AgentAssetNativeField, AgentAssetNativeFields } from "@openducktor/contracts";
import { agentAssetTargets } from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { createFormState } from "./agent-asset-form-model";
import { type FormPage, formPages } from "./agent-asset-form-pages";
import { FormSidebar } from "./agent-asset-form-sidebar";
import { RuntimePage } from "./agent-asset-runtime-page";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { useAgentAssetForm } from "./use-agent-asset-form";

const USER_SCOPE = { runnerId: TEST_RUNNER_ID, workspace: null };

const field = (overrides: Partial<AgentAssetNativeField>): AgentAssetNativeField => ({
  key: "background",
  type: "boolean",
  values: [],
  description: "Runs the skill in the background.",
  example: "background: true",
  deprecated: false,
  ...overrides,
});

const skillFields = (skill: AgentAssetNativeField[]): AgentAssetNativeFields => ({
  skill,
  subagent: [],
  mcp_server: [],
});

const SHARED_FILE = {
  kind: "skill" as const,
  level: "user" as const,
  location: "~/.agents/skills",
  readers: ["claude" as const, "codex" as const, "antigravity" as const],
  nativeFormat: "yaml" as const,
  pathTemplate: "/skills/{name}/SKILL.md",
};

const targets = agentAssetTargets([
  {
    runtimeKind: "claude",
    creatable: [SHARED_FILE],
    nativeFields: skillFields([
      field({}),
      field({ key: "license", type: "string", description: "Names the license." }),
      field({
        key: "agent",
        type: "string",
        description: "Names the subagent.",
        requires: { key: "context", value: "fork" },
      }),
    ]),
  },
  {
    runtimeKind: "codex",
    creatable: [SHARED_FILE],
    nativeFields: skillFields([
      field({
        key: "metadata.short-description",
        type: "string",
        description: "Short text.",
        label: "Short description (SKILL.md)",
      }),
      field({ key: "max-turns", type: "number", description: "Stops after this number of turns." }),
      field({ key: "tools", type: "string_list", description: "Names the tools." }),
    ]),
  },
  {
    runtimeKind: "antigravity",
    creatable: [SHARED_FILE],
    nativeFields: skillFields([
      field({ key: "disable-slash-command", setBy: "invocation", description: "Hides it." }),
    ]),
  },
]);

function Editor(): ReactElement {
  const form = useAgentAssetForm({
    initialState: createFormState({
      kind: "skill",
      level: "user",
      runtimes: ["claude", "codex", "antigravity"],
    }),
    targets,
    workspaceName: null,
    onClose: () => {},
  });
  const [page, setPage] = useState<FormPage>("claude");
  const runtime = formPages(form).runtimes.find(({ runtimeKind }) => runtimeKind === page);
  return (
    <>
      <FormSidebar form={form} page={page} onPageChange={setPage} />
      {runtime ? <RuntimePage form={form} modelResource={null} {...runtime} /> : null}
      <output aria-label="Options">{JSON.stringify(form.state.nativeOptions.codex ?? {})}</output>
    </>
  );
}

const renderEditor = () =>
  render(
    <QueryProvider connection={createTestClientConnection({ client: {} })}>
      <AgentAssetScopeProvider scope={USER_SCOPE} checkout={null}>
        <Editor />
      </AgentAssetScopeProvider>
    </QueryProvider>,
  );

const options = () => JSON.parse(screen.getByLabelText("Options").textContent ?? "{}");

describe("runtime pages", () => {
  test("the sidebar gives each runtime a page with the options that it reads", () => {
    renderEditor();
    const pages = screen.getByRole("complementary", { name: "Form pages" });

    expect(within(pages).getByRole("button", { name: "General" })).toBeTruthy();
    expect(within(pages).getByRole("button", { name: "Instructions" })).toBeTruthy();
    expect(screen.getByText("Background")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Agent" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/^Needs/).textContent).toBe("Needs context set to fork.");
    expect(screen.queryByText("Short description (SKILL.md)")).toBeNull();

    fireEvent.click(within(pages).getByRole("button", { name: "Codex" }));
    expect(screen.getByText("Short description (SKILL.md)")).toBeTruthy();
    expect(screen.getByText("Metadata")).toBeTruthy();
    expect(screen.queryByText("Background")).toBeNull();

    fireEvent.click(within(pages).getByRole("button", { name: "Antigravity" }));
    expect(screen.getByText("disable-slash-command")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Disable slash command" })).toBeNull();
  });

  test("a control sets its option, its default removes it, and the sidebar counts the set ones", async () => {
    renderEditor();
    const pages = screen.getByRole("complementary", { name: "Form pages" });
    const choose = async (option: RegExp) => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Background" }));
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("option", { name: option }));
      });
    };

    await choose(/^Off/);
    expect(options()).toEqual({ background: false });
    expect(within(pages).getByRole("button", { name: "Claude 1" })).toBeTruthy();

    await choose(/^Default/);
    expect(options()).toEqual({});

    fireEvent.click(within(pages).getByRole("button", { name: "Codex" }));
    const shortDescription = screen.getByRole("textbox", { name: "Short description (SKILL.md)" });
    fireEvent.change(shortDescription, { target: { value: "Reviews" } });
    expect(options()).toEqual({ "metadata.short-description": "Reviews" });
    fireEvent.change(shortDescription, { target: { value: "" } });
    expect(options()).toEqual({});
  });

  test("Reset empties a number and a list control", () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Codex" }));
    const turns = screen.getByRole("spinbutton", { name: "Max turns" });
    const tools = screen.getByRole("textbox", { name: "Tools" });
    if (!(turns instanceof HTMLInputElement) || !(tools instanceof HTMLTextAreaElement)) {
      throw new Error("Expected an input and a text area.");
    }
    fireEvent.change(turns, { target: { value: "5" } });
    fireEvent.change(tools, { target: { value: "Bash, " } });
    expect(options()).toEqual({ "max-turns": 5, tools: ["Bash"] });
    expect(tools.value).toBe("Bash, ");

    fireEvent.click(screen.getByRole("button", { name: "Reset Max turns to the default" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset Tools to the default" }));

    expect(options()).toEqual({});
    expect(turns.value).toBe("");
    expect(tools.value).toBe("");
  });
});
