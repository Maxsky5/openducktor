import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { WorkspaceTile } from "./workspace-tile";

const workspace = (abbreviation: string | null) => ({
  workspaceName: "fieldnotes",
  abbreviation,
  tileColor: null,
  iconDataUrl: null,
});

const labelClassOf = (abbreviation: string | null, size: "xs" | "md"): string => {
  const rendered = render(<WorkspaceTile workspace={workspace(abbreviation)} size={size} />);
  const label = rendered.container.querySelector("span > span");
  const className = label?.className ?? "";
  rendered.unmount();
  return className;
};

describe("WorkspaceTile", () => {
  test("shows the initials of the name when the workspace has no letters", () => {
    const rendered = render(<WorkspaceTile workspace={workspace(null)} size="md" />);
    expect(rendered.container.textContent).toBe("FI");
    rendered.unmount();
  });

  test("shrinks a 3 character label so it fits each tile size", () => {
    expect(labelClassOf("AB", "md")).toContain("text-xs");
    expect(labelClassOf("iOS", "md")).toContain("text-[0.625rem]");
    expect(labelClassOf("AB", "xs")).toContain("text-[0.5625rem]");
    expect(labelClassOf("WWW", "xs")).toContain("text-[0.4375rem]");
  });
});
