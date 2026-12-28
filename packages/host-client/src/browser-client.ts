import {
  type BrowserAnnotationCapture,
  type BrowserAnnotationCaptureRequest,
  type BrowserDevToolsOpenResponse,
  type BrowserEngineState,
  type BrowserFailure,
  type BrowserPickerSetRequest,
  type BrowserPromptAnswerRequest,
  type BrowserSitePermissionsRequest,
  type BrowserSitePermissionsResetRequest,
  type BrowserSitePermissionsResponse,
  type BrowserTabFrameStateRequest,
  type BrowserTabNavigateRequest,
  type BrowserTabOpenRequest,
  type BrowserTabSetSharedRequest,
  type BrowserTabSetViewportRequest,
  type BrowserTabStartRequest,
  type BrowserTabSummary,
  type BrowserTabsListResponse,
  type HostCommandInput,
  type HostCommandName,
  type HostCommandResult,
  browserAnnotationCaptureRequestSchema,
  browserPickerSetRequestSchema,
  browserPromptAnswerRequestSchema,
  browserSitePermissionsRequestSchema,
  browserSitePermissionsResetRequestSchema,
  browserTabFrameStateRequestSchema,
  browserTabNavigateRequestSchema,
  browserTabOpenRequestSchema,
  browserTabSetSharedRequestSchema,
  browserTabSetViewportRequestSchema,
  browserTabStartRequestSchema,
  type RunnerBrowserDownloadRef,
  type RunnerBrowserTabRef,
  type RunnerId,
  runnerBrowserDownloadRefSchema,
  runnerBrowserTabRefSchema,
} from "@openducktor/contracts";
import { HostInvokeError, type HostCommandInvoke } from "./invoke-utils";

export class HostBrowserClientError extends Error {
  readonly code: BrowserFailure["code"];
  readonly failure: BrowserFailure;
  override readonly cause: unknown;

  constructor(failure: BrowserFailure, cause: unknown) {
    super(failure.message);
    this.name = "HostBrowserClientError";
    this.code = failure.code;
    this.failure = failure;
    this.cause = cause;
  }
}

/** Host commands of browser tabs. A typed browser failure becomes `HostBrowserClientError`. */
export class HostBrowserClient {
  constructor(private readonly invokeFn: HostCommandInvoke) {}

  private async invoke<Command extends HostCommandName>(
    command: Command,
    request: HostCommandInput<Command>,
  ): Promise<HostCommandResult<Command>> {
    try {
      return await this.invokeFn(command, request);
    } catch (cause) {
      if (cause instanceof HostInvokeError && cause.failure?.kind === "browser") {
        throw new HostBrowserClientError(cause.failure.browserFailure, cause);
      }
      throw cause;
    }
  }

  async browserStateRead(runnerId: RunnerId): Promise<BrowserEngineState> {
    return this.invoke("browser_state_read", { runnerId });
  }

  async browserTabsList(runnerId: RunnerId): Promise<BrowserTabsListResponse> {
    return this.invoke("browser_tabs_list", { runnerId });
  }

  async browserTabOpen(input: BrowserTabOpenRequest): Promise<BrowserTabSummary> {
    return this.invoke("browser_tab_open", browserTabOpenRequestSchema.parse(input));
  }

  /** Gives a saved tab its page. A tab that started stays as it is. */
  async browserTabStart(input: BrowserTabStartRequest): Promise<BrowserTabSummary> {
    return this.invoke("browser_tab_start", browserTabStartRequestSchema.parse(input));
  }

  /** Reports the page state of a tab that this client shows in a frame. */
  async browserTabFrameState(input: BrowserTabFrameStateRequest): Promise<void> {
    return this.invoke("browser_tab_frame_state", browserTabFrameStateRequestSchema.parse(input));
  }

  async browserTabClose(input: RunnerBrowserTabRef): Promise<void> {
    return this.invoke("browser_tab_close", runnerBrowserTabRefSchema.parse(input));
  }

  async browserTabNavigate(input: BrowserTabNavigateRequest): Promise<void> {
    return this.invoke("browser_tab_navigate", browserTabNavigateRequestSchema.parse(input));
  }

  async browserTabSetShared(input: BrowserTabSetSharedRequest): Promise<BrowserTabSummary> {
    return this.invoke("browser_tab_set_shared", browserTabSetSharedRequestSchema.parse(input));
  }

  async browserTabSetViewport(input: BrowserTabSetViewportRequest): Promise<BrowserTabSummary> {
    return this.invoke("browser_tab_set_viewport", browserTabSetViewportRequestSchema.parse(input));
  }

  async browserPromptAnswer(input: BrowserPromptAnswerRequest): Promise<void> {
    return this.invoke("browser_prompt_answer", browserPromptAnswerRequestSchema.parse(input));
  }

  async browserSitePermissionsRead(
    input: BrowserSitePermissionsRequest,
  ): Promise<BrowserSitePermissionsResponse> {
    return this.invoke(
      "browser_site_permissions_read",
      browserSitePermissionsRequestSchema.parse(input),
    );
  }

  async browserSitePermissionsReset(input: BrowserSitePermissionsResetRequest): Promise<void> {
    return this.invoke(
      "browser_site_permissions_reset",
      browserSitePermissionsResetRequestSchema.parse(input),
    );
  }

  async browserPickerSet(input: BrowserPickerSetRequest): Promise<void> {
    return this.invoke("browser_picker_set", browserPickerSetRequestSchema.parse(input));
  }

  async browserAnnotationCapture(
    input: BrowserAnnotationCaptureRequest,
  ): Promise<BrowserAnnotationCapture> {
    return this.invoke(
      "browser_annotation_capture",
      browserAnnotationCaptureRequestSchema.parse(input),
    );
  }

  async browserDownloadReveal(input: RunnerBrowserDownloadRef): Promise<void> {
    return this.invoke("browser_download_reveal", runnerBrowserDownloadRefSchema.parse(input));
  }

  async browserPopupWindowShow(input: RunnerBrowserTabRef): Promise<void> {
    return this.invoke("browser_popup_window_show", runnerBrowserTabRefSchema.parse(input));
  }

  async browserDevToolsOpen(input: RunnerBrowserTabRef): Promise<BrowserDevToolsOpenResponse> {
    return this.invoke("browser_devtools_open", runnerBrowserTabRefSchema.parse(input));
  }
}
