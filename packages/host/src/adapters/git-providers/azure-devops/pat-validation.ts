import type { AzureDevOpsRepository } from "@openducktor/contracts";
import { azureDevOpsCollectionUrl } from "@openducktor/core";
import { Effect } from "effect";
import { HostOperationError, HostValidationError } from "../../../effect/host-errors";
import { PROVIDER_REQUEST_TIMEOUT, runProviderRequest } from "../git-provider-fetch";
import { readAzureDevOpsError } from "./error-response";
import { azureDevOpsJsonSchema } from "./json";
import { parseAzureRepository } from "./models";
import type { AzureDevOpsFetch } from "./rest-client";

export const validatePat = (
  fetchImplementation: AzureDevOpsFetch,
  repository: AzureDevOpsRepository,
  pat: string,
) => {
  const base = `${azureDevOpsCollectionUrl(repository)}/${encodeURIComponent(repository.project)}`;
  const url = new URL(`${base}/_apis/git/repositories/${encodeURIComponent(repository.name)}`);
  url.searchParams.set("api-version", "7.0");
  const readResponse = (response: Response) =>
    Effect.gen(function* () {
      if (response.status >= 300 && response.status < 400) {
        return yield* Effect.fail(
          new HostOperationError({
            operation: "azureDevOps.connection.validatePat",
            message:
              "Azure DevOps PAT validation returned an unexpected redirect. Check the configured service address.",
            details: { status: response.status },
          }),
        );
      }
      if (!response.ok) {
        const { message } = yield* readAzureDevOpsError(response);
        return yield* Effect.fail(
          new HostOperationError({
            operation: "azureDevOps.connection.validatePat",
            message: `Azure DevOps rejected the replacement PAT with HTTP ${response.status}${message ? `: ${message}` : ""}. The prior connection remains active.`,
            details: { status: response.status },
          }),
        );
      }
      const body = yield* Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) =>
          new HostOperationError({
            operation: "azureDevOps.connection.validatePat",
            message:
              "Azure DevOps did not return repository details. Check the service address. The prior connection remains active.",
            cause,
          }),
      });
      yield* Effect.try({
        try: () => parseAzureRepository(azureDevOpsJsonSchema.parse(body), repository),
        catch: (cause) =>
          cause instanceof HostValidationError
            ? cause
            : new HostOperationError({
                operation: "azureDevOps.connection.validatePat",
                message:
                  "Azure DevOps returned invalid repository details. Check the service address. The prior connection remains active.",
                cause,
              }),
      });
    });

  return runProviderRequest(
    (signal) =>
      Effect.tryPromise({
        try: () =>
          fetchImplementation(url, {
            redirect: "manual",
            signal,
            headers: {
              Accept: "application/json",
              Authorization: `Basic ${Buffer.from(`:${pat}`).toString("base64")}`,
            },
          }),
        catch: (cause) =>
          new HostOperationError({
            operation: "azureDevOps.connection.validatePat",
            message:
              "Azure DevOps PAT validation failed before the service returned a response. Check the service address, network, and TLS certificate.",
            cause,
          }),
      }),
    readResponse,
    () =>
      new HostOperationError({
        operation: "azureDevOps.connection.validatePat",
        message: `Azure DevOps PAT validation timed out after ${PROVIDER_REQUEST_TIMEOUT}. Check the service address and network. The prior connection remains active.`,
      }),
  );
};
