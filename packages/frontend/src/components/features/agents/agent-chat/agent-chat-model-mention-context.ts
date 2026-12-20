import { createContext } from "react";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";

export const ModelMentionScopeContext = createContext<SessionMentionScope | null>(null);
