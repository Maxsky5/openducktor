import "../test-support/dom-environment";
import { afterEach, expect, test } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import { createEmptyScopeState, toFailedScopeState } from "./model/scope-state";
import { useComparisonView } from "./session-comparison-view";

type Reads = Parameters<typeof useComparisonView>[0];
type Comparison = Parameters<typeof useComparisonView>[1];

const viewOf = (comparison: Partial<Comparison>, targetError: string | null) => {
  const empty = createEmptyScopeState();
  const reads: Partial<Reads> = {
    scopeStatesByScope: {
      uncommitted: empty,
      target: targetError === null ? empty : toFailedScopeState(empty, targetError),
    },
    loadedScopesByScope: { uncommitted: true, target: targetError !== null },
    isLoading: false,
  };
  const input = { repo: null, worktreePath: "/repo", label: "origin/main", checkout: null };
  // SAFETY: the view reads only the fields that each case gives.
  return renderHook(() => useComparisonView(reads as Reads, comparison as Comparison, input)).result
    .current;
};

const target = { remote: "origin", branch: "main" };

afterEach(cleanup);

test("gives a failed diff read or comparison check as the read failure of Branch changes", () => {
  const diffFailure = "fatal: bad object refs/remotes/origin/main";
  const resolved = {
    target,
    resolvedTarget: "refs/remotes/origin/main",
    isPending: false,
    unavailableReason: null,
    failure: null,
  };
  expect(viewOf(resolved, diffFailure)).toMatchObject({
    comparisonUnavailableReason: diffFailure,
    comparisonReadError: diffFailure,
  });

  const checkFailure = "Check repository permissions.";
  const blocked = { target, resolvedTarget: null, isPending: false };
  expect(
    viewOf({ ...blocked, unavailableReason: checkFailure, failure: checkFailure }, null),
  ).toMatchObject({
    comparisonUnavailableReason: checkFailure,
    comparisonReadError: checkFailure,
  });

  const state = "Fetch origin/main or choose another branch.";
  expect(viewOf({ ...blocked, unavailableReason: state, failure: null }, null)).toMatchObject({
    comparisonUnavailableReason: state,
    comparisonReadError: null,
  });
});
