import type { CodexSessionScopePolicy } from "./codex-session-scope-policy";
import {
  type CodexAppServerApprovalsReviewer,
  type CodexAppServerAskForApproval,
  type CodexAppServerConfigRequirementsReadResponse,
} from "@openducktor/contracts";
import type { CodexAppServerClient } from "./types";

/** The approval settings and the model that Codex reports for a thread request. */
type CodexThreadLaunchReview = {
  approvalPolicy: CodexAppServerAskForApproval;
  approvalsReviewer: CodexAppServerApprovalsReviewer;
  sandbox: import("@openducktor/contracts").CodexAppServerSandboxPolicy;
  model: string;
  thread: { id: string };
};

const MODEL_NAMESPACE = /^[A-Za-z0-9_-]+$/;

/**
 * Whether Codex sends the approvals of `model` to automatic review. This copies the Codex
 * `auto_review_required_for_model` match: an exact model slug, or the slug after one provider
 * namespace such as `openai/`.
 */
const codexAutoReviewRequiredForModel = (
  requiredOnModels: readonly string[] | null | undefined,
  model: string,
): boolean => {
  if (!requiredOnModels) return false;
  const [namespace, slug, ...rest] = model.split("/");
  if (slug === undefined) return requiredOnModels.includes(model);
  if (rest.length > 0 || !MODEL_NAMESPACE.test(namespace ?? "")) return false;
  return requiredOnModels.includes(slug);
};

const autoReviewModelProblem = (
  requirements: CodexAppServerConfigRequirementsReadResponse["requirements"],
  model: string,
): string | null =>
  codexAutoReviewRequiredForModel(requirements?.autoReview?.requiredOnModels, model)
    ? `The managed Codex requirement auto_review.required_on_models lists model '${model}', so Codex sends its approvals to automatic review. The Workflow designer approval tools need user review. Select another model for the session, or remove the model from auto_review.required_on_models (for example in requirements.toml).`
    : null;

/**
 * Fails before a Workflow designer session uses `model` when a managed requirement sends the
 * approvals of that model to automatic review.
 */
export const requireCodexWorkflowDesignerModelReview = async (
  client: Pick<CodexAppServerClient, "configRequirementsRead">,
  model: string,
): Promise<void> => {
  const { requirements } = await client.configRequirementsRead();
  const problem = autoReviewModelProblem(requirements, model);
  if (problem)
    throw new Error(`Cannot use Codex model '${model}' in a Workflow designer session. ${problem}`);
};

const threadReviewProblem = (
  response: CodexThreadLaunchReview,
  requirementsRead: PromiseSettledResult<CodexAppServerConfigRequirementsReadResponse>,
): string | null => {
  const threadId = response.thread.id;
  if (requirementsRead.status === "rejected") {
    const reason =
      requirementsRead.reason instanceof Error
        ? requirementsRead.reason.message
        : String(requirementsRead.reason);
    return `OpenDucktor could not read the managed Codex requirements for Workflow designer thread '${threadId}', so it cannot confirm user review. Fix the Codex requirements, then open the session again. Codex reported: ${reason}`;
  }
  const modelProblem = autoReviewModelProblem(requirementsRead.value.requirements, response.model);
  if (modelProblem)
    return `Codex did not accept user review for Workflow designer thread '${threadId}'. ${modelProblem}`;
  const { approvalPolicy, approvalsReviewer } = response;
  const kept = [
    ...(approvalPolicy === "never" ? ["approval policy 'never'"] : []),
    ...(approvalsReviewer === "user" ? [] : [`approvals reviewer '${approvalsReviewer}'`]),
  ];
  if (kept.length === 0) return null;
  return `Codex did not accept user review for Workflow designer thread '${threadId}': it keeps ${kept.join(" and ")}. The Workflow designer approval tools need an approval policy other than 'never' and the approvals reviewer 'user'. Remove the managed Codex requirement that locks approval_policy or approvals_reviewer (for example in requirements.toml), then open the session again.`;
};

const readOnlyProblem = ({ sandbox, approvalPolicy }: CodexThreadLaunchReview) =>
  sandbox.type === "readOnly" && !sandbox.networkAccess && approvalPolicy === "never"
    ? null
    : "Codex could not keep this subagent read-only. Check the managed sandbox and approval settings.";

const rejectThread = async (
  client: Pick<CodexAppServerClient, "threadUnsubscribe">,
  response: CodexThreadLaunchReview,
  message: string,
): Promise<never> => {
  try {
    await client.threadUnsubscribe({ threadId: response.thread.id });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${message} OpenDucktor also could not leave the thread: ${reason}`, {
      cause,
    });
  }
  throw new Error(message);
};

/** Check the user review of a Workflow designer and the sandbox of a read-only child before input. */
export const reviewedThreadClient = (
  client: CodexAppServerClient,
  sessionPolicy: CodexSessionScopePolicy,
  release: (threadId: string) => void,
): CodexAppServerClient => {
  const readOnly = sessionPolicy.sessionScope.subagent?.binding.rolePolicy.readOnly;
  if (!sessionPolicy.workflowDesigner && !readOnly) return client;
  const reviewed = async <Response extends CodexThreadLaunchReview>(
    request: Promise<Response>,
  ): Promise<Response> => {
    let response: Response;
    let problem: string | null;
    if (readOnly) {
      response = await request;
      problem = readOnlyProblem(response);
    } else {
      const [opened, requirementsRead] = await Promise.allSettled([
        request,
        client.configRequirementsRead(),
      ]);
      if (opened.status === "rejected") throw opened.reason;
      response = opened.value;
      problem = threadReviewProblem(response, requirementsRead);
    }
    if (!problem) return response;
    try {
      return await rejectThread(client, response, problem);
    } finally {
      release(response.thread.id);
    }
  };
  return {
    ...client,
    threadStart: (params) => reviewed(client.threadStart(params)),
    threadResume: (params, onResponse) => reviewed(client.threadResume(params, onResponse)),
    threadFork: (params) => reviewed(client.threadFork(params)),
  };
};
