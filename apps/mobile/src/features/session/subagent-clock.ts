import { createSubagentClock } from "@openducktor/frontend-core/sessions/session-view/use-subagent-duration";
import { appStateVisibility } from "@/composition/app-visibility";

export const subagentClock = createSubagentClock(appStateVisibility);
