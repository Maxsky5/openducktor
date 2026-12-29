import { usageReportReadInputSchema } from "@openducktor/contracts";
import { readServerUsage } from "../../application/usage/server-usage";
import type { RunnerRegistryPort } from "../../ports/runner-registry-port";
import { type HostCommandArgs, parseCommandInput } from "./command-inputs";

export const createUsageCommandHandlers = (registry: RunnerRegistryPort) => ({
  usage_report_read: (args: HostCommandArgs) =>
    readServerUsage(
      registry,
      parseCommandInput(usageReportReadInputSchema, args, "usage_report_read"),
    ),
});
