import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  CLAUDE_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  workspaceProviderSetupCommitSchema,
  type AgentModelDefault,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { HostClient } from "@openducktor/host-client";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren, ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  type LocalWorkspaceDetails,
  localOnlyProviderSetupClient,
  localOnlyWorkspaceDetails,
} from "@/test-utils/workspace-provider-setup-fixture";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import type { WorkspaceStateContextValue } from "@/types/state-slices";
import {
  WorkspaceCreationBackAction,
  WorkspaceCreationFields,
  WorkspaceCreationSubmitAction,
} from "./workspace-creation-form";
import { getModelWarnings } from "./workspace-model-warnings";
import { useWorkspaceCreation } from "./use-workspace-creation";
import {
  type WorkspaceCreationModelSurface,
  useWorkspaceCreationWithRecommendedDefault,
} from "./use-workspace-creation-models";
import { testWorkspaceRecordCheckout } from "@openducktor/frontend-core/test-support/runner-fixture";

const views = new Set<ReturnType<typeof render>>();
afterEach(() => {
  for (const view of views) view.unmount();
  views.clear();
});

const record = (input: Omit<LocalWorkspaceDetails, "defaultTargetBranch">): WorkspaceRecord => ({
  workspaceId: input.workspaceId,
  workspaceName: input.workspaceName,
  abbreviation: input.abbreviation ?? null,
  tileColor: input.tileColor ?? null,
  isActive: true,
  checkout: testWorkspaceRecordCheckout(input.repoPath),
});

const catalog: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/o3",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "o3",
      modelName: "o3",
      variants: ["low", "high"],
    },
  ],
  defaultModelsByProvider: { openai: "o3" },
  profiles: [],
};

const surface: WorkspaceCreationModelSurface = {
  availableRuntimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR],
  catalogResources: [
    {
      runtimeKind: "codex",
      runtimeProfileId: "codex",
      catalog,
      isLoading: false,
      unavailableReason: null,
      isEnabled: true,
      error: null,
      retry: async () => {},
    },
  ],
  favoriteState: {
    favorites: [],
    isLoading: false,
    readError: null,
    isMutationPending: false,
    mutationError: null,
    canMutate: false,
    toggleFavorite: () => {},
    retryRead: () => {},
    retryMutation: () => {},
  },
  isLoadingRuntimeDefinitions: false,
  isLoadingCatalog: false,
  errors: [],
  getCatalogForRuntime: () => catalog,
  isCatalogLoadingForRuntime: () => false,
  retry: async () => {},
};

function CreationHarness({
  commit,
  onSuccess = () => {},
  modelSurface = surface,
}: {
  commit: WorkspaceStateContextValue["commitWorkspaceProviderSetup"];
  onSuccess?: () => void;
  modelSurface?: WorkspaceCreationModelSurface;
}): ReactElement {
  const rawCreation = useWorkspaceCreation({
    workspaces: [],
    commitWorkspaceProviderSetup: commit,
    onSuccess,
  });
  const creation = useWorkspaceCreationWithRecommendedDefault(rawCreation, modelSurface);
  return (
    <>
      <button type="button" onClick={() => void creation.confirmRepo("/repo")}>
        Choose repo
      </button>
      <button type="button" onClick={() => void creation.confirmRepo("/other")}>
        Choose other
      </button>
      <button
        type="button"
        onClick={() =>
          creation.updateModelDraft((current) => ({
            ...current,
            defaultModel: {
              runtimeKind: "codex",
              providerId: "openai",
              modelId: "o3",
              variant: "low",
              profileId: "",
            },
          }))
        }
      >
        Choose model
      </button>
      <button
        type="button"
        onClick={() =>
          creation.updateModelDraft((current) => ({
            ...current,
            // @ts-expect-error Pass a malformed draft to test validation before the host commit.
            defaultModel: { providerId: "openai", modelId: "o3" },
          }))
        }
      >
        Choose invalid model
      </button>
      <p data-testid="created-id">{creation.createdWorkspaceId ?? ""}</p>
      <WorkspaceCreationFields controller={creation} modelSurface={modelSurface} />
      <WorkspaceCreationBackAction controller={creation} />
      <WorkspaceCreationSubmitAction controller={creation} />
    </>
  );
}
/** Wraps a tree in a test connection whose provider setup detects no provider. */
const providerSetupWrapper = (client: Partial<HostClient> = {}) => {
  const connection = createTestClientConnection({
    client: { ...localOnlyProviderSetupClient(), ...client },
  });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
  return ({ children }: PropsWithChildren): ReactElement => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );
};
const renderHarness = (
  props: Parameters<typeof CreationHarness>[0],
  client?: Partial<HostClient>,
) => {
  const Wrapper = providerSetupWrapper(client);
  const view = render(
    <Wrapper>
      <CreationHarness {...props} />
    </Wrapper>,
  );
  views.add(view);
  return view;
};
const outcome = (
  input: Parameters<WorkspaceStateContextValue["commitWorkspaceProviderSetup"]>[0],
) => ({
  workspace: record(localOnlyWorkspaceDetails(input)),
  registrationSaved: true,
  settingsSaved: true,
  credentialsSaved: true,
  phase: "complete" as const,
  error: null,
});
const chooseRepo = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Choose repo" }));
  await screen.findByRole("button", { name: "Skip Git provider setup" });
};
const skipProvider = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Skip Git provider setup" }));
  await screen.findByLabelText("Workspace name");
  // The repository default branch loads after the details stage opens.
  await screen.findByText("main");
};
const advanceToModels = async () => {
  await chooseRepo();
  await skipProvider();
  fireEvent.click(screen.getByRole("button", { name: "Continue to models" }));
  await screen.findByRole("button", { name: "Open repository" });
};

describe("workspace creation", () => {
  test.each([
    { runtime: null, profileId: "", expectedProfile: undefined, variant: "", warningCount: 0 },
    {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      profileId: "",
      expectedProfile: undefined,
      variant: "",
      warningCount: 0,
    },
    {
      runtime: CODEX_RUNTIME_DESCRIPTOR,
      profileId: "",
      expectedProfile: undefined,
      variant: "retired",
      warningCount: 5,
    },
    {
      runtime: CLAUDE_RUNTIME_DESCRIPTOR,
      profileId: "old-opencode-profile",
      expectedProfile: undefined,
      variant: "",
      warningCount: 0,
    },
    {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      profileId: "",
      expectedProfile: undefined,
      variant: "",
      warningCount: 0,
    },
    {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      profileId: "retired",
      expectedProfile: "retired",
      variant: "",
      warningCount: 5,
    },
    {
      runtime: OPENCODE_RUNTIME_DESCRIPTOR,
      profileId: " build ",
      expectedProfile: "build",
      variant: "",
      warningCount: 0,
    },
  ])(
    "opens with optional defaults, profile '$profileId', and effort '$variant'",
    async ({ runtime, profileId, expectedProfile, variant, warningCount }) => {
      const commit = mock(async (input) =>
        outcome(workspaceProviderSetupCommitSchema.parse(input)),
      );
      const success = mock(() => {});
      const modelCatalog: AgentModelCatalog = {
        ...catalog,
        runtime: runtime ?? CODEX_RUNTIME_DESCRIPTOR,
        profiles: [{ id: "build", label: "Build", mode: "primary" }],
      };
      const modelSurface: WorkspaceCreationModelSurface = {
        ...surface,
        availableRuntimeDefinitions: runtime ? [runtime] : [],
        catalogResources: runtime
          ? [
              {
                ...surface.catalogResources[0]!,
                runtimeKind: runtime.kind,
                runtimeProfileId: runtime.kind,
                catalog: modelCatalog,
              },
            ]
          : [],
        getCatalogForRuntime: () => modelCatalog,
      };
      const harness = createHookHarness(
        () =>
          useWorkspaceCreation({
            workspaces: [],
            commitWorkspaceProviderSetup: commit,
            onSuccess: success,
          }),
        {},
        { wrapper: providerSetupWrapper() },
      );
      await harness.mount();
      try {
        await harness.run(async (state) => {
          await state.confirmRepo("/optional-model-test");
        });
        await harness.run(async (state) => {
          await state.skipProvider();
        });
        await harness.waitFor((state) => state.defaultTargetBranch !== null);
        await harness.run((state) => {
          state.next();
          if (runtime) {
            const model = {
              runtimeKind: runtime.kind,
              providerId: "openai",
              modelId: "o3",
              variant,
              profileId,
            };
            state.updateModelDraft(() => ({
              defaultModel: model,
              agentDefaults: { spec: model, planner: model, build: model, qa: model },
            }));
          }
        });
        await harness.run(async (state) => {
          expect(getModelWarnings(state.modelDraft, modelSurface)).toHaveLength(warningCount);
          await state.submit();
        });
        expect(harness.getLatest().error).toBeNull();
        expect(success).toHaveBeenCalledTimes(1);
        expect(commit).toHaveBeenCalledTimes(1);
        const input = commit.mock.calls[0]?.[0];
        if (runtime) {
          const expected: AgentModelDefault = {
            runtimeKind: runtime.kind,
            providerId: "openai",
            modelId: "o3",
          };
          if (expectedProfile) expected.profileId = expectedProfile;
          if (variant) expected.variant = variant;
          expect(input?.defaultModel).toEqual(expected);
          expect(Object.values(input?.agentDefaults ?? {})).toEqual([
            expected,
            expected,
            expected,
            expected,
          ]);
        } else {
          expect(input?.defaultModel).toBeUndefined();
          expect(input?.agentDefaults).toEqual({});
        }
      } finally {
        await harness.unmount();
      }
    },
  );

  test("saves the repository default branch as the default target branch", async () => {
    const commit = mock(async (input) => outcome(input));
    renderHarness({ commit });
    await advanceToModels();
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0]?.[0].defaultTargetBranch).toEqual({ branch: "main" });
  });

  test("shows why Git cannot tell the default branch and saves the branch that the user chooses", async () => {
    const commit = mock(async (input) => outcome(input));
    const reason = "Git does not know the default branch of the remote origin.";
    renderHarness(
      { commit },
      {
        workspaceProviderSetupTargetBranches: async () => ({
          repositoryDefault: { kind: "unknown", reason },
          branches: [
            { name: "develop", isCurrent: true, isRemote: false },
            { name: "origin/develop", isCurrent: false, isRemote: true },
          ],
        }),
      },
    );
    await chooseRepo();
    fireEvent.click(screen.getByRole("button", { name: "Skip Git provider setup" }));
    expect(await screen.findByText(reason)).toBeTruthy();
    const next = screen.getByRole("button", { name: "Continue to models" });
    expect(next.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Default target branch" }));
    fireEvent.click(await screen.findByRole("option", { name: /^origin\/develop/ }));
    expect(screen.queryByText(reason)).toBeNull();
    fireEvent.click(next);
    fireEvent.click(await screen.findByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0]?.[0].defaultTargetBranch).toEqual({
      remote: "origin",
      branch: "develop",
    });
  });

  test("reads the branches again when the user chooses the same repository again", async () => {
    const reason = "The repository has no remote and its branch main has no commits.";
    let commits = 0;
    renderHarness(
      { commit: mock(async (input) => outcome(input)) },
      {
        workspaceProviderSetupTargetBranches: async () =>
          commits === 0
            ? { repositoryDefault: { kind: "unknown", reason }, branches: [] }
            : {
                repositoryDefault: { kind: "detected", targetBranch: { branch: "main" } },
                branches: [{ name: "main", isCurrent: true, isRemote: false }],
              },
      },
    );
    await chooseRepo();
    fireEvent.click(screen.getByRole("button", { name: "Skip Git provider setup" }));
    expect(await screen.findByText(reason)).toBeTruthy();
    commits = 1;
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await chooseRepo();
    await skipProvider();
    expect(screen.queryByText(reason)).toBeNull();
  });

  test("keeps each submission error readable and allows correction", async () => {
    const failure =
      "defaultModel.modelId: Model is unavailable.\nagentDefaults.qa.variant: Choose an effort.";
    const commit = mock(async () => {
      throw new Error(failure);
    });
    renderHarness({ commit });
    await advanceToModels();
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(failure);
    expect(screen.getByRole("button", { name: "Read saved creation progress" })).toBeTruthy();
    expect(alert.classList.contains("whitespace-pre-line")).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(false);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Open repository" }).disabled,
    ).toBe(false);
  });

  test.each(["partial result", "rejection", "complete result"] as const)(
    "discards an unmounted setup after the commit returns a %s",
    async (failure) => {
      const pending = Promise.withResolvers<void>();
      let ownedId: string | undefined;
      const commit = mock(async (input) => {
        ownedId = input.setupId;
        const result = outcome(input);
        await pending.promise;
        if (failure === "rejection") throw new Error("Commit failed");
        if (failure === "complete result") return result;
        return { ...result, phase: "credentials" as const, error: "Credential transfer failed" };
      });
      const success = mock(() => {});
      const discard = localOnlyProviderSetupClient().workspaceProviderSetupDiscard;
      const cleanup = mock(discard);
      const h = createHookHarness(
        () =>
          useWorkspaceCreation({
            workspaces: [],
            commitWorkspaceProviderSetup: commit,
            onSuccess: success,
          }),
        {},
        {
          wrapper: providerSetupWrapper({
            workspaceProviderSetupDiscard: (ref) =>
              ref.setupId === ownedId ? cleanup(ref) : discard(ref),
          }),
        },
      );
      let submission: Promise<void> | undefined;
      await h.mount();
      try {
        await h.run(async (state) => {
          await state.confirmRepo(`/unmounted-commit-${failure.replaceAll(" ", "-")}`);
        });
        await h.run(async (state) => {
          await state.skipProvider();
        });
        await h.waitFor((state) => state.defaultTargetBranch !== null);
        await h.run((state) => state.next());
        await h.run((state) => {
          submission = state.submit();
        });
        await h.waitFor(() => commit.mock.calls.length === 1);
        await h.unmount();
        expect(cleanup).not.toHaveBeenCalled();
        pending.resolve();
        await submission;
        await waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1), { timeout: 200 });
        expect(success).not.toHaveBeenCalled();
      } finally {
        pending.resolve();
        await submission;
        await h.unmount();
      }
    },
  );
  test("checks a detected provider before Continue and checks again after edits", async () => {
    const {
      workspaceProviderSetupBegin: begin,
      workspaceProviderSetupDetect: detect,
      workspaceProviderSetupStatus: status,
    } = localOnlyProviderSetupClient();
    const reads = mock(async () => ({
      health: {
        providerId: "github" as const,
        enabled: true,
        available: true,
        executablePath: "/bin/gh",
        version: null,
        account: null,
        authenticated: true,
        repositoryMappingValid: true,
      },
      connection: null,
    }));
    let ownedId: string | undefined;
    const workspaceProviderSetupDetect: HostClient["workspaceProviderSetupDetect"] = async (ref) =>
      ref.setupId === ownedId
        ? {
            outcome: "detected",
            candidates: [
              {
                remoteNames: ["origin"],
                config: {
                  id: "github",
                  enabled: true,
                  autoDetected: true,
                  repository: { host: "github.com", owner: "owner", name: "repo" },
                },
              },
            ],
            gitlabOrigin: null,
          }
        : detect(ref);
    const h = createHookHarness(
      () =>
        useWorkspaceCreation({
          workspaces: [],
          commitWorkspaceProviderSetup: mock(async (input) => outcome(input)),
        }),
      {},
      {
        wrapper: providerSetupWrapper({
          workspaceProviderSetupBegin: async (input) => {
            const ref = await begin(input);
            if (input.repoPath === "/early-provider-check") ownedId = ref.setupId;
            return ref;
          },
          workspaceProviderSetupDetect,
          workspaceProviderSetupStatus: async (ref) => {
            if (ref.setupId !== ownedId) return status(ref);
            return reads();
          },
        }),
      },
    );
    await h.mount();
    try {
      await h.run(async (state) => {
        await state.confirmRepo("/early-provider-check");
      });
      await h.waitFor((state) => !state.provider.detecting && state.provider.pending === null);
      expect(reads).toHaveBeenCalledTimes(1);
      await h.waitFor((state) => state.provider.status?.health?.available === true);
      expect(h.getLatest().stage).toBe("provider");
      await h.run(async (state) => {
        await state.continueProvider();
      });
      expect(h.getLatest().stage).toBe("information");
      expect(reads).toHaveBeenCalledTimes(1);
      await h.run((state) => {
        state.back();
      });
      await h.run((state) => {
        state.provider.update((draft) => ({
          ...draft,
          github: { ...draft.github, owner: "edited" },
        }));
      });
      await h.waitFor((state) => state.provider.pending === null);
      expect(h.getLatest().provider.status).toBeNull();
      reads.mockImplementationOnce(async () => {
        throw new Error("Repository access failed");
      });
      await h.run(async (state) => {
        await state.continueProvider();
      });
      expect(reads).toHaveBeenCalledTimes(2);
      expect(h.getLatest().stage).toBe("provider");
      expect(h.getLatest().provider.error).toContain("Repository access failed");
      await h.run(async (state) => {
        await state.continueProvider();
      });
      expect(reads).toHaveBeenCalledTimes(3);
      expect(h.getLatest().stage).toBe("information");
    } finally {
      await h.unmount();
    }
  });
  test("keeps cleanup failure visible before reopening a closed workspace", async () => {
    const closed = {
      ...record({ workspaceId: "closed", workspaceName: "Closed", repoPath: "/closed" }),
      isActive: false,
    };
    const reopen = mock(async () => {});
    const success = mock(() => {});
    let allowChange = false;
    const originalDiscard = localOnlyProviderSetupClient().workspaceProviderSetupDiscard;
    let failCleanup = true;
    let ownedId: string | undefined;
    const h = createHookHarness(
      () =>
        useWorkspaceCreation({
          workspaces: [],
          commitWorkspaceProviderSetup: mock(async (input) => outcome(input)),
          resolveRepoPath: async (path) =>
            path === "/closed"
              ? { kind: "closed", workspace: closed }
              : { kind: "new", repoPath: path },
          onReopenClosedWorkspace: reopen,
          onSuccess: success,
          runWorkspaceChange: async (change) => {
            if (!allowChange) return false;
            await change();
            return true;
          },
        }),
      {},
      {
        wrapper: providerSetupWrapper({
          workspaceProviderSetupDiscard: async (ref) => {
            if (ref.setupId === ownedId && failCleanup) throw new Error("Cleanup unavailable");
            return originalDiscard(ref);
          },
        }),
      },
    );
    await h.mount();
    try {
      await h.run(async (state) => {
        await state.confirmRepo("/new-reopen-test");
      });
      ownedId = h.getLatest().provider.session?.setupId;
      await h.run((state) => state.back());
      await h.run(async (state) => {
        await state.confirmRepo("/closed").catch(() => {});
      });
      expect(reopen).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
      expect(h.getLatest().provider.error).toContain("Cleanup unavailable");
      expect(h.getLatest().provider.session?.setupId).toBe(ownedId);
      failCleanup = false;
      await h.run(async (state) => {
        await state.confirmRepo("/closed");
      });
      expect(reopen).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
      expect(h.getLatest().repoPath).toBe("");
      expect(h.getLatest().provider.session).toBeNull();
      allowChange = true;
      await h.run(async (state) => {
        await state.confirmRepo("/closed");
      });
      expect(reopen).toHaveBeenCalledTimes(1);
      expect(success).toHaveBeenCalledTimes(1);
      expect(h.getLatest().provider.session).toBeNull();
    } finally {
      await h.unmount();
    }
  });
  test("clears the abandoned path and starts a new setup after returning from the chooser", async () => {
    const h = createHookHarness(
      () =>
        useWorkspaceCreation({
          workspaces: [],
          commitWorkspaceProviderSetup: mock(async (input) => outcome(input)),
        }),
      {},
      { wrapper: providerSetupWrapper() },
    );
    await h.mount();
    try {
      await h.run(async (state) => {
        await state.confirmRepo("/abandoned-test");
      });
      const oldId = h.getLatest().provider.session?.setupId;
      await h.run(async (state) => {
        expect(await state.abandon()).toBe(true);
      });
      expect(h.getLatest().repoPath).toBe("");
      expect(h.getLatest().stage).toBe("repository");
      await h.run((state) => {
        state.openPicker();
      });
      await h.run((state) => {
        state.closePicker();
        state.reviewRepo();
      });
      expect(h.getLatest().stage).toBe("repository");
      await h.run(async (state) => {
        await state.confirmRepo("/abandoned-test");
      });
      expect(h.getLatest().provider.session?.setupId).not.toBe(oldId);
      await h.run(async (state) => {
        await state.skipProvider();
      });
      expect(h.getLatest().stage).toBe("information");
    } finally {
      await h.unmount();
    }
  });
  test("keeps provider setup optional and retains details across navigation", async () => {
    const commit = mock(async (input) => outcome(input));
    renderHarness({ commit });
    await chooseRepo();
    expect(screen.getByLabelText("Selected repository path").textContent).toBe("/repo");
    await skipProvider();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to models" }));
    expect(screen.getAllByRole("button", { name: "Select model, Select a model" })).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace name").value).toBe("Renamed");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await skipProvider();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText<HTMLInputElement>("Workspace ID").value).toBe("renamed");
    expect(commit).not.toHaveBeenCalled();
  });
  test("asks only for the name and branch, and keeps the ID under Advanced", async () => {
    renderHarness({ commit: mock(async (input) => outcome(input)) });
    await chooseRepo();
    await skipProvider();
    expect(screen.queryByLabelText("Tile letters")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: /color/i })).toBeNull();
    expect(screen.queryByLabelText("Workspace ID")).toBeNull();

    const advanced = screen.getByRole("button", { name: "Advanced" });
    fireEvent.click(advanced);
    fireEvent.change(screen.getByLabelText("Workspace ID"), { target: { value: "Bad ID" } });
    // An invalid ID keeps its field in view, so the error never points at a hidden field.
    fireEvent.click(advanced);
    expect(screen.getByLabelText("Workspace ID").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("Workspace ID must contain");
    expect(screen.getByLabelText("Workspace name").getAttribute("aria-invalid")).toBe("false");

    // A fixed ID stays in view until the user closes the section.
    fireEvent.change(screen.getByLabelText("Workspace ID"), { target: { value: "good-id" } });
    expect(screen.getByLabelText("Workspace ID").getAttribute("aria-invalid")).toBe("false");
    fireEvent.click(advanced);
    expect(screen.queryByLabelText("Workspace ID")).toBeNull();
  });
  test("keeps provider selection on its step until Continue", async () => {
    const commit = mock(async (input) => outcome(input));
    renderHarness({ commit });
    await chooseRepo();
    fireEvent.click(screen.getByRole("radio", { name: "GitHub" }));
    await screen.findByRole("switch", { name: "Enable GitHub" });
    fireEvent.click(screen.getByRole("radio", { name: "No provider" }));
    expect(screen.getByRole("radio", { name: "No provider" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.queryByLabelText("Workspace name")).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Continue to workspace information" })
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue to workspace information" }));
    await screen.findByLabelText("Workspace name");
    expect(commit).not.toHaveBeenCalled();
  });
  test("submits workspace details and current models only on the final action", async () => {
    const commit = mock(async (input) => outcome(workspaceProviderSetupCommitSchema.parse(input)));
    const onSuccess = mock(() => {});
    renderHarness({ commit, onSuccess });
    await advanceToModels();
    expect(commit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Choose model" }));
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: "repo",
      workspaceName: "repo",
      agentDefaults: {},
      defaultModel: { runtimeKind: "codex", providerId: "openai", modelId: "o3", variant: "low" },
    });
    expect(commit.mock.calls[0]?.[0].defaultModel).not.toHaveProperty("profileId");
    // The tile look is a Settings choice, so a new workspace starts with the automatic tile.
    expect(commit.mock.calls[0]?.[0]).not.toHaveProperty("abbreviation");
    expect(commit.mock.calls[0]?.[0]).not.toHaveProperty("tileColor");
  });

  test("proposes the latest Claude Opus in high effort on creation and preserves an explicit Clear across Back and Next", async () => {
    const claudeCatalog: AgentModelCatalog = {
      runtime: CLAUDE_RUNTIME_DESCRIPTOR,
      models: [
        {
          id: "claude-opus-4-8",
          providerId: "claude",
          providerName: "Claude",
          modelId: "claude-opus-4-8",
          modelName: "Opus 4.8",
          variants: ["low", "medium", "high"],
        },
        {
          id: "claude-opus-5-5",
          providerId: "claude",
          providerName: "Claude",
          modelId: "claude-opus-5-5",
          modelName: "Opus 5.5",
          aliases: ["opus"],
          variants: ["low", "medium", "high", "max"],
        },
      ],
      defaultModelsByProvider: { claude: "claude-opus-5-5" },
    };
    const claudeSurface: WorkspaceCreationModelSurface = {
      ...surface,
      availableRuntimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR, CODEX_RUNTIME_DESCRIPTOR],
      catalogResources: [
        {
          runtimeKind: "claude",
          runtimeProfileId: "claude",
          catalog: claudeCatalog,
          isLoading: false,
          unavailableReason: null,
          isEnabled: true,
          error: null,
          retry: async () => {},
        },
        ...surface.catalogResources,
      ],
      getCatalogForRuntime: (kind) => (kind === "claude" ? claudeCatalog : catalog),
    };
    const commit = mock(async (input) => outcome(workspaceProviderSetupCommitSchema.parse(input)));
    const onSuccess = mock(() => {});

    renderHarness({ commit, onSuccess, modelSurface: claudeSurface });
    await advanceToModels();

    // Auto-proposed latest Claude Opus in high effort without any "Recommended" badge.
    expect(
      await screen.findByRole("button", { name: /Select model, Claude, Opus 5.5, Effort high/ }),
    ).toBeTruthy();
    expect(screen.queryByText(/Recommended/i)).toBeNull();

    // Naming model is shown on creation and submits alongside the proposed default model.
    const namingSection = screen.getByRole("region", { name: "Naming model" });
    const namingTrigger = within(namingSection).getByRole("button", {
      name: "Select model, Select a model",
    });
    fireEvent.click(namingTrigger);
    fireEvent.click(await screen.findByRole("button", { name: "Select Opus 4.8 model" }));
    expect(
      within(namingSection).getByRole("button", { name: /Select model, Claude, Opus 4.8/ }),
    ).toBe(namingTrigger);
    // The picker stays open for the effort. Close it, and wait until it returns the focus.
    const refocused = new Promise((resolve) =>
      namingTrigger.addEventListener("focus", resolve, { once: true }),
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await act(() => refocused);

    // Submitting sends both the proposed default model and the chosen naming model.
    // A browser focuses the action on mouse down, and the focus closes the open picker.
    const openRepository = screen.getByRole("button", { name: "Open repository" });
    act(() => openRepository.focus());
    expect(screen.queryByRole("button", { name: "Select Opus 4.8 model" })).toBeNull();
    fireEvent.click(openRepository);
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    // The focused button opens its tooltip, which places itself after the submit.
    await act(async () => {});
    expect(commit.mock.calls[0]?.[0].defaultModel).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-opus-5-5",
      variant: "high",
    });
    expect(commit.mock.calls[0]?.[0].namingModel).toEqual({
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-opus-4-8",
      variant: "low",
    });
  });

  test("preserves an explicit Clear on the proposed default model across Back and Next", async () => {
    const claudeCatalog: AgentModelCatalog = {
      runtime: CLAUDE_RUNTIME_DESCRIPTOR,
      models: [
        {
          id: "claude-opus-5-5",
          providerId: "claude",
          providerName: "Claude",
          modelId: "claude-opus-5-5",
          modelName: "Opus 5.5",
          aliases: ["opus"],
          variants: ["low", "medium", "high", "max"],
        },
      ],
      defaultModelsByProvider: { claude: "claude-opus-5-5" },
    };
    const claudeSurface: WorkspaceCreationModelSurface = {
      ...surface,
      availableRuntimeDefinitions: [CLAUDE_RUNTIME_DESCRIPTOR],
      catalogResources: [
        {
          runtimeKind: "claude",
          runtimeProfileId: "claude",
          catalog: claudeCatalog,
          isLoading: false,
          unavailableReason: null,
          isEnabled: true,
          error: null,
          retry: async () => {},
        },
      ],
      getCatalogForRuntime: (kind) => (kind === "claude" ? claudeCatalog : null),
    };
    const commit = mock(async (input) => outcome(workspaceProviderSetupCommitSchema.parse(input)));
    const onSuccess = mock(() => {});

    renderHarness({ commit, onSuccess, modelSurface: claudeSurface });
    await advanceToModels();

    const defaultSection = screen.getByRole("region", { name: "Default model" });
    expect(
      within(defaultSection).getByRole("button", {
        name: /Select model, Claude, Opus 5.5, Effort high/,
      }),
    ).toBeTruthy();

    fireEvent.click(within(defaultSection).getByRole("button", { name: "Clear" }));
    expect(
      within(defaultSection).getByRole("button", { name: "Select model, Select a model" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue to models" }));
    await screen.findByRole("button", { name: "Open repository" });
    expect(
      within(screen.getByRole("region", { name: "Default model" })).getByRole("button", {
        name: "Select model, Select a model",
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0]?.[0].defaultModel).toBeUndefined();
  });
  test("retains a partial workspace and retries the same setup", async () => {
    let calls = 0;
    const commit = mock(async (input) => ({
      ...outcome(input),
      phase: ++calls === 1 ? ("credentials" as const) : ("complete" as const),
      error: calls === 1 ? "Workspace saved. Credential transfer failed. Retry." : null,
    }));
    const onSuccess = mock(() => {});
    renderHarness({ commit, onSuccess });
    await advanceToModels();
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await screen.findByText(/Credential transfer failed/);
    expect(screen.getByTestId("created-id").textContent).toBe("repo");
    expect(onSuccess).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[1]?.[0].setupId).toBe(commit.mock.calls[0]?.[0].setupId);
  });
  test.each(["commit reply", "acknowledgement", "acknowledgement reply"] as const)(
    "finishes creation after a lost %s without losing setup ownership",
    async (failure) => {
      let ownedId: string | undefined;
      let failCommit = failure === "commit reply";
      let failAcknowledgement = failure !== "commit reply";
      const commit = mock(async (input) => {
        const result = outcome(input);
        if (failCommit) {
          failCommit = false;
          throw new Error("Commit reply lost");
        }
        return result;
      });
      const success = mock(() => {});
      const discard = localOnlyProviderSetupClient().workspaceProviderSetupDiscard;
      const acknowledge = mock(async (ref: Parameters<typeof discard>[0]) => {
        if (failAcknowledgement) {
          failAcknowledgement = false;
          if (failure === "acknowledgement reply") await discard(ref);
          throw new Error("Acknowledgement unavailable");
        }
        return discard(ref);
      });
      const h = createHookHarness(
        () =>
          useWorkspaceCreation({
            workspaces: [],
            commitWorkspaceProviderSetup: commit,
            onSuccess: success,
          }),
        {},
        {
          wrapper: providerSetupWrapper({
            workspaceProviderSetupDiscard: (ref) =>
              ref.setupId === ownedId ? acknowledge(ref) : discard(ref),
          }),
        },
      );
      await h.mount();
      try {
        await h.run(async (state) => {
          await state.confirmRepo(`/completion-${failure.replaceAll(" ", "-")}`);
        });
        ownedId = h.getLatest().provider.session?.setupId;
        await h.run(async (state) => {
          await state.skipProvider();
        });
        await h.waitFor((state) => state.defaultTargetBranch !== null);
        await h.run((state) => state.next());
        await h.run(async (state) => {
          await state.submit();
        });
        expect(success).not.toHaveBeenCalled();
        expect(h.getLatest().provider.session?.setupId).toBe(ownedId);
        expect(h.getLatest().error).toContain(
          failure === "commit reply" ? "Commit reply lost" : "Acknowledgement unavailable",
        );
        if (failure !== "commit reply") {
          expect(h.getLatest().createdWorkspaceId).toBeTruthy();
          await h.run((state) => state.back());
          expect(h.getLatest().stage).toBe("models");
        }
        await h.run(async (state) => {
          await state.submit();
        });
        expect(success).toHaveBeenCalledTimes(1);
        expect(commit).toHaveBeenCalledTimes(failure === "commit reply" ? 2 : 1);
        expect(acknowledge).toHaveBeenCalledTimes(failure === "commit reply" ? 1 : 2);
        expect(h.getLatest().provider.session).toBeNull();
        expect(h.getLatest().error).toBeNull();
      } finally {
        await h.unmount();
      }
    },
  );
  test("waits for acknowledgement before opening and retries a failed open without committing again", async () => {
    let ownedId: string | undefined;
    const commit = mock(async (input) => {
      ownedId = input.setupId;
      return outcome(input);
    });
    const onSuccess = mock((): void => {
      throw new Error("Opening unavailable");
    });
    const discard = localOnlyProviderSetupClient().workspaceProviderSetupDiscard;
    const acknowledgement = Promise.withResolvers<void>();
    try {
      renderHarness(
        { commit, onSuccess },
        {
          workspaceProviderSetupDiscard: async (ref) => {
            if (ref.setupId === ownedId) await acknowledgement.promise;
            await discard(ref);
          },
        },
      );
      await advanceToModels();
      fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
      await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
      expect(onSuccess).not.toHaveBeenCalled();
      acknowledgement.resolve();
      await screen.findByText(/Opening unavailable/);
      onSuccess.mockImplementation(() => {});
      fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(2));
      expect(commit).toHaveBeenCalledTimes(1);
    } finally {
      acknowledgement.resolve();
    }
  });
  test("blocks blank names but saves unavailable optional defaults with a warning", async () => {
    const commit = mock(async (input) => outcome(input));
    renderHarness({
      commit,
      modelSurface: { ...surface, catalogResources: [], getCatalogForRuntime: () => null },
    });
    await chooseRepo();
    await skipProvider();
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "" } });
    expect(screen.getByRole("alert").textContent).toContain("Workspace name cannot be blank");
    expect(screen.getByLabelText("Workspace name").getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(screen.getByLabelText("Workspace name"), { target: { value: "repo" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to models" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose model" }));
    await screen.findByText(/Default model is unavailable/);
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0]?.[0].defaultModel).toEqual({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "o3",
      variant: "low",
    });
  });
  test("does not offer saved-progress recovery for a local model error", async () => {
    const commit = mock(async (input) => outcome(input));
    renderHarness({ commit });
    await advanceToModels();
    fireEvent.click(screen.getByRole("button", { name: "Choose invalid model" }));
    fireEvent.click(screen.getByRole("button", { name: "Open repository" }));
    await screen.findByText(/Default Model.*runtime/);
    expect(commit).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Read saved creation progress" })).toBeNull();
  });
});
