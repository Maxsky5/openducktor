import {
  azureOrganizationConnectionOpenSchema,
  azureOrganizationConnectionRefSchema,
  cloneRepositoryListInputSchema,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { AzureOrganizationConnectionService } from "../../application/workspaces/azure-organization-connection-service";
import type { CloneRepositoryListPort } from "../../ports/clone-repository-list-port";
import type { HostCommandHandlerDefinitions } from "../router/host-command-router";
import { decodeCommandInput, parseCommandInput } from "./command-inputs";

export const createCloneRepositoryCommandHandlers = (
  repositories: CloneRepositoryListPort,
  azureConnections: AzureOrganizationConnectionService,
) =>
  ({
    azure_organization_connection_open: (args) =>
      decodeCommandInput(
        azureOrganizationConnectionOpenSchema,
        args,
        "azure_organization_connection_open",
      ).pipe(Effect.flatMap(azureConnections.open)),
    azure_organization_connection_get: (args) =>
      decodeCommandInput(
        azureOrganizationConnectionRefSchema,
        args,
        "azure_organization_connection_get",
      ).pipe(Effect.flatMap(({ connectionId }) => azureConnections.get(connectionId))),
    azure_organization_connection_discard: (args) =>
      decodeCommandInput(
        azureOrganizationConnectionRefSchema,
        args,
        "azure_organization_connection_discard",
      ).pipe(Effect.flatMap(({ connectionId }) => azureConnections.discard(connectionId))),
    workspace_clone_repositories_list: (args) =>
      repositories.list(
        parseCommandInput(
          cloneRepositoryListInputSchema,
          args,
          "workspace_clone_repositories_list",
        ),
      ),
  }) satisfies HostCommandHandlerDefinitions;
