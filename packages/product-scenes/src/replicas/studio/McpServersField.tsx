// The MCP servers field of a new session, from session-mcp-accordion-field.tsx: the closed accordion
// with the count of the enabled servers and their names. The start dialog and the fork dialog show
// it.
import { ChevronDown, Plug } from "lucide-react";
import type { ReactElement } from "react";
import { SESSION_SERVERS } from "../../sample/mcp-servers";
import type { RuntimeKind } from "../../sample/models";
import "./McpServersField.css";

export const MCP_FIELD_LABEL = "MCP servers";

export function McpServersField({ runtime }: { runtime: RuntimeKind }): ReactElement {
  const { enabled, total } = SESSION_SERVERS[runtime];
  return (
    <div className="st-field">
      <b>{MCP_FIELD_LABEL}</b>
      <span className="msf">
        <Plug />
        <span className="msf-count">{`${enabled.length} of ${total} enabled`}</span>
        <small>{enabled.join(", ")}</small>
        <ChevronDown />
      </span>
    </div>
  );
}
