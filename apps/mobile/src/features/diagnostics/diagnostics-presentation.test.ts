import { describe, expect, test } from "bun:test";
import {
  diagnosticsCheckErrorTone,
  diagnosticsStatusAccessibilityLabel,
  runtimeExecutableText,
} from "./diagnostics-presentation";

describe("diagnostics presentation", () => {
  test("only a setup warning keeps its errors as warnings", () => {
    expect(diagnosticsCheckErrorTone({ status: { health: "warning", label: "Needs setup" } })).toBe(
      "warning",
    );
    expect(diagnosticsCheckErrorTone({ status: { health: "failed", label: "Issue" } })).toBe(
      "destructive",
    );
  });

  test("a runtime without a configured executable says so in plain text", () => {
    expect(runtimeExecutableText({ executablePath: null })).toEqual({
      text: "Default executable",
      isPath: false,
    });
    expect(runtimeExecutableText({ executablePath: "/usr/local/bin/codex" })).toEqual({
      text: "/usr/local/bin/codex",
      isPath: true,
    });
  });

  test("a status name includes its subject", () => {
    expect(diagnosticsStatusAccessibilityLabel("Git", { health: "ok", label: "Available" })).toBe(
      "Git: Available",
    );
  });
});
