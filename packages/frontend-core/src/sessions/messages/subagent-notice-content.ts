import {
  type AgentMessageSender,
  type MessageContextBodyPart,
  type SubagentResult,
  parseSessionLink,
  readSubagentNotice,
} from "@openducktor/contracts";

export type VisibleMessagePart = MessageContextBodyPart & { subagentReply?: true };

function outcomeParts(result: SubagentResult, source: VisibleMessagePart): VisibleMessagePart[] {
  switch (result.outcome) {
    case "cancelled":
      return [{ kind: "text", text: " was cancelled." }];
    case "failed":
      return [
        { kind: "text", text: ` failed.\n${result.problem.reason}\n${result.problem.correction}` },
      ];
    case "succeeded": {
      if (result.answer === null)
        return [{ kind: "text", text: " finished without a text reply." }];
      const parts: VisibleMessagePart[] = [
        { kind: "text", text: " finished." },
        { kind: "text", text: `\n${result.answer}`, subagentReply: true },
      ];
      if (result.more) parts.push({ kind: "text", text: "\nFull reply in " }, source);
      return parts;
    }
  }
}

/** Show the same session links and answers without the agent's routing instructions. */
export function visibleMessageBody(
  sender: AgentMessageSender | null,
  body: MessageContextBodyPart[],
) {
  const part = body[0];
  if (sender?.kind !== "tools" || body.length !== 1 || part?.kind !== "text") return body;
  const notice = readSubagentNotice(part.text);
  if (!notice) return body;
  return notice.flatMap((row, index) => {
    const session = row.session && parseSessionLink(row.session);
    const source: VisibleMessagePart = session
      ? { kind: "context", context: { kind: "session", session, title: row.title } }
      : { kind: "text", text: row.title };
    const parts: VisibleMessagePart[] = [source];
    if (index) parts.unshift({ kind: "text", text: "\n\n" });
    if ("requestId" in row) parts.push({ kind: "text", text: " asked a question." });
    else parts.push(...outcomeParts(row, source));
    return parts;
  });
}
