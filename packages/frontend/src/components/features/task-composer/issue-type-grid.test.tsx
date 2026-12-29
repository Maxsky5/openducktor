import { specPlanBuildWorkflow } from "@openducktor/workflows";

import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { IssueTypeGrid } from "./issue-type-grid";
import { issueTypeChoices } from "@openducktor/frontend-core/tasks/create/task-composer-options";

describe("IssueTypeGrid", () => {
  test("selects a type when a card is clicked", () => {
    const onSelectIssueType = mock(() => {});
    const { unmount } = render(
      <IssueTypeGrid
        choices={issueTypeChoices(specPlanBuildWorkflow)}
        selectedIssueType={null}
        onSelectIssueType={onSelectIssueType}
      />,
    );

    const featureCard = screen.getAllByRole("button")[0];
    if (!featureCard) {
      throw new Error("expected feature card button");
    }

    fireEvent.click(featureCard);

    expect(onSelectIssueType).toHaveBeenCalledWith("feature");
    unmount();
  });
});
