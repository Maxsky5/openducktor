import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { builtinWorkflowDocument, nextVersionDocument } from "@openducktor/workflows";
import { exportWorkflowFile } from "../application/workflow-library/workflow-file-codec";

/** Writes a valid shared workflow file with the ID `design-flow` into a checkout. */
export const writeRepositoryWorkflow = async (checkout: string, label = "Design flow") => {
  const document = builtinWorkflowDocument();
  document.definition.id = "design-flow";
  document.definition.label = label;
  const folder = path.join(checkout, ".openducktor/workflows");
  await mkdir(folder, { recursive: true });
  await writeFile(
    path.join(folder, "design-flow.workflow.yaml"),
    exportWorkflowFile(nextVersionDocument(document, [], 1), []).text,
  );
};
