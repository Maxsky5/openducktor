import { usageReportReadInputSchema } from "@openducktor/contracts";
import {
  readServerUsage,
  type ServerUsageDependencies,
} from "../../application/usage/server-usage";
import { type HostCommandArgs, parseCommandInput } from "./command-inputs";

export const createUsageCommandHandlers = (dependencies: ServerUsageDependencies) => ({
  usage_report_read: (args: HostCommandArgs) =>
    readServerUsage(
      dependencies,
      parseCommandInput(usageReportReadInputSchema, args, "usage_report_read"),
    ),
});
