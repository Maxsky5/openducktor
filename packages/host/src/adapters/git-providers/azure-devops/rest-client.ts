import { azureDevOpsCollectionUrl } from "@openducktor/core";
import { type AzureDevOpsRepository } from "@openducktor/contracts";
import { Effect } from "effect";
import { type HostError, HostOperationError } from "../../../effect/host-errors";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import {
  PROVIDER_REQUEST_TIMEOUT,
  type GitProviderFetch,
  runProviderRequest,
} from "../git-provider-fetch";
import { readAzureDevOpsError } from "./error-response";
import { azureDevOpsJsonListSchema, azureDevOpsJsonSchema, type AzureDevOpsJson } from "./json";
import { azureDevOpsProjectUrl } from "./repository-identity";
import type { GitProviderReadScope } from "../../../ports/git-provider-workspace";

export type AzureDevOpsFetch = GitProviderFetch;

export type AzureDevOpsRequest = {
  operation: string;
  path: string;
  apiVersion?: string;
  method?: "GET" | "POST" | "PATCH";
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  body?: AzureDevOpsJson;
  /** Requests the organization instead of the project of the repository. */
  organizationWide?: boolean;
};

type AzureDevOpsResponse = {
  body: AzureDevOpsJson;
  continuationToken: string | null;
};

export type AzureDevOpsRestClient = {
  request(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
    request: AzureDevOpsRequest,
  ): Effect.Effect<AzureDevOpsResponse, HostError>;
  readContinuationPages(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
    request: AzureDevOpsRequest,
  ): Effect.Effect<AzureDevOpsJson[], HostError>;
  /** Reads one page of a list: `top` rows after the first `skip` rows. */
  readOffsetPage(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
    request: AzureDevOpsRequest,
    page: { top: number; skip: number },
  ): Effect.Effect<AzureDevOpsJson[], HostError>;
  readOffsetPages(
    repoConfig: GitProviderReadScope,
    repository: AzureDevOpsRepository,
    request: AzureDevOpsRequest,
  ): Effect.Effect<AzureDevOpsJson[], HostError>;
};

export const createAzureDevOpsRestClient = ({
  connection,
  fetchImplementation = fetch,
  rejectedCredentialAdvice = "Sign in again or replace the PAT in the repository settings.",
}: {
  connection: Pick<AzureDevOpsConnectionPort, "getAuthorization">;
  fetchImplementation?: AzureDevOpsFetch;
  /** What the user does after a rejected credential. A setup has no repository settings yet. */
  rejectedCredentialAdvice?: string;
}): AzureDevOpsRestClient => {
  const request: AzureDevOpsRestClient["request"] = (repoConfig, repository, input) =>
    Effect.gen(function* () {
      const authorization = yield* connection.getAuthorization(repoConfig, repository);
      const url = buildApiUrl(repository, input);
      const headers = {
        Accept: "application/json",
        Authorization: authorization.headerValue,
      };
      const requestInit: RequestInit = {
        method: input.method ?? "GET",
        redirect: "manual",
        headers,
      };
      if (input.body !== undefined) {
        requestInit.headers = { ...headers, "Content-Type": "application/json" };
        requestInit.body = JSON.stringify(input.body);
      }
      const readResponse = (response: Response) =>
        Effect.gen(function* () {
          if (response.status >= 300 && response.status < 400) {
            return yield* Effect.fail(
              new HostOperationError({
                operation: input.operation,
                message: `Azure DevOps ${input.operation} returned an unexpected redirect. Check the configured service address.`,
                details: { status: response.status },
              }),
            );
          }
          if (!response.ok) {
            const { message: serverMessage, typeKey } = yield* readAzureDevOpsError(response);
            return yield* Effect.fail(
              new HostOperationError<{ status: number; typeKey?: string }>({
                operation: input.operation,
                message: failureMessage(
                  input.operation,
                  response.status,
                  serverMessage,
                  rejectedCredentialAdvice,
                ),
                details:
                  typeKey === undefined
                    ? { status: response.status }
                    : { status: response.status, typeKey },
              }),
            );
          }
          const text = yield* Effect.tryPromise({
            try: () => response.text(),
            catch: (cause) =>
              new HostOperationError({
                operation: input.operation,
                message: `Azure DevOps ${input.operation} returned an unreadable response.`,
                cause,
              }),
          });
          const body: AzureDevOpsJson = text
            ? yield* Effect.try({
                try: () => azureDevOpsJsonSchema.parse(JSON.parse(text)),
                catch: (cause) =>
                  new HostOperationError({
                    operation: input.operation,
                    message: `Azure DevOps ${input.operation} returned invalid JSON.`,
                    cause,
                  }),
              })
            : null;
          return {
            body,
            continuationToken: response.headers.get("x-ms-continuationtoken"),
          };
        });

      return yield* runProviderRequest(
        (signal) =>
          Effect.tryPromise({
            try: () =>
              fetchImplementation(url, {
                ...requestInit,
                signal,
              }),
            catch: (cause) =>
              new HostOperationError({
                operation: input.operation,
                message: `Azure DevOps ${input.operation} failed before the server returned a response. Check the server address, network, and TLS certificate.`,
                cause,
              }),
          }),
        readResponse,
        () =>
          new HostOperationError({
            operation: input.operation,
            message: `Azure DevOps ${input.operation} timed out after ${PROVIDER_REQUEST_TIMEOUT}. Check the server address and network.`,
          }),
      );
    });

  const readOffsetPage: AzureDevOpsRestClient["readOffsetPage"] = (
    repoConfig,
    repository,
    input,
    { top, skip },
  ) =>
    request(repoConfig, repository, {
      ...input,
      query: { ...input.query, $top: top, $skip: skip },
    }).pipe(Effect.flatMap((response) => readList(response.body, input.operation)));

  return {
    request,
    readOffsetPage,
    readContinuationPages(repoConfig, repository, input) {
      return Effect.gen(function* () {
        const values: AzureDevOpsJson[] = [];
        let continuationToken: string | undefined;
        do {
          const response = yield* request(repoConfig, repository, {
            ...input,
            query: { ...input.query, continuationToken },
          });
          values.push(...(yield* readList(response.body, input.operation)));
          continuationToken = response.continuationToken ?? undefined;
        } while (continuationToken !== undefined);
        return values;
      });
    },
    readOffsetPages(repoConfig, repository, input) {
      return Effect.gen(function* () {
        const values: AzureDevOpsJson[] = [];
        const pageSize = 100;
        let offset = 0;
        while (true) {
          const page = yield* readOffsetPage(repoConfig, repository, input, {
            top: pageSize,
            skip: offset,
          });
          values.push(...page);
          if (page.length < pageSize) {
            return values;
          }
          offset += page.length;
        }
      });
    },
  };
};

const buildApiUrl = (repository: AzureDevOpsRepository, request: AzureDevOpsRequest): string => {
  const base = request.organizationWide
    ? azureDevOpsCollectionUrl(repository)
    : azureDevOpsProjectUrl(repository);
  const url = new URL(`${base}/_apis/${request.path}`);
  url.searchParams.set("api-version", request.apiVersion ?? "7.0");
  for (const [name, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(name, String(value));
    }
  }
  return url.toString();
};

const readList = (body: AzureDevOpsJson, operation: string) => {
  const parsed = azureDevOpsJsonListSchema.safeParse(body);
  return parsed.success
    ? Effect.succeed(parsed.data.value)
    : Effect.fail(
        new HostOperationError({
          operation,
          message: `Azure DevOps ${operation} returned a malformed list response.`,
        }),
      );
};

const failureMessage = (
  operation: string,
  status: number,
  serverMessage: string,
  rejectedCredentialAdvice: string,
): string => {
  const detail = serverMessage ? `: ${serverMessage}` : "";
  if (status === 401) {
    return `Azure DevOps rejected the credential (HTTP 401)${detail}. ${rejectedCredentialAdvice}`;
  }
  return `Azure DevOps ${operation} failed with HTTP ${status}${detail}. ${failureGuidance(status)}`;
};

const failureGuidance = (status: number): string => {
  if (status === 403) {
    return "The account lacks permission for this operation. Check repository, build, and policy access.";
  }
  if (status === 404) {
    return "The repository is missing or inaccessible to this account.";
  }
  return "Check the configured Azure DevOps address and Server 2022 compatibility.";
};
