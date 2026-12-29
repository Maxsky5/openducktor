import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { DiagnosticsToastIssue } from "@openducktor/frontend-core/diagnostics/check-diagnostics";

export function useDiagnosticsToasts(diagnosticsToastIssues: DiagnosticsToastIssue[]): void {
  const issueSignaturesRef = useRef(new Map<string, string>());

  useEffect(() => {
    const issueSignatures = issueSignaturesRef.current;
    const nextIssueIds = new Set(diagnosticsToastIssues.map((issue) => issue.id));

    for (const issueId of issueSignatures.keys()) {
      if (nextIssueIds.has(issueId)) {
        continue;
      }

      toast.dismiss(issueId);
      issueSignatures.delete(issueId);
    }

    for (const issue of diagnosticsToastIssues) {
      const signature = `${issue.severity}:${issue.title}:${issue.description}`;
      if (issueSignatures.get(issue.id) === signature) {
        continue;
      }

      toast.error(issue.title, {
        id: issue.id,
        description: issue.description,
        duration: Number.POSITIVE_INFINITY,
      });

      issueSignatures.set(issue.id, signature);
    }
  }, [diagnosticsToastIssues]);

  const dismissTrackedIssues = useCallback(() => {
    const issueSignatures = issueSignaturesRef.current;
    for (const issueId of issueSignatures.keys()) {
      toast.dismiss(issueId);
    }
    issueSignatures.clear();
  }, []);

  useEffect(() => dismissTrackedIssues, [dismissTrackedIssues]);
}
