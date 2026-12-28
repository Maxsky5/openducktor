// The right panel of a task session: the Artifacts, Diffs, and CI Checks tabs of panel-tab-kinds.ts,
// with ArtifactPanel.tsx, GitPanel.tsx, and ChecksPanel.tsx.
import { all, must } from "../../motion/dom";
import { designPixel, pop, riseIn } from "../../motion/effects";
import type { Scene } from "../../motion/scene";
import { countTo } from "../../motion/text";
import type { ArtifactLabels, GitFile, PanelId } from "./model";
import { fileList } from "./file-list";
import { type Lines, lineTotals } from "./file-tree";
import type { FileTab } from "./GitHeader";
import { selectTab } from "./side-panels";

export type Checks = "passing" | "pending";

/** The controller of the right panel of the window `root`. */
export function studioPanels(scene: Scene, root: HTMLElement) {
  const body = must(root, "[data-panel-body]");
  const panel = (id: PanelId): HTMLElement => must(body, `[data-panel="${id}"]`);
  const strip = must(root, '[data-strip="right"]');
  const tab = (id: PanelId): HTMLElement => must(strip, `[data-ptab="${id}"]`);

  const setPanel = (id: PanelId): void => selectTab(strip, body, id);
  /** The CI Checks tab shows only when the task has a pull request. */
  const setTab = (id: PanelId, shown: boolean): void => {
    tab(id).hidden = !shown;
  };
  /** Shows or hides a tab at the playhead. A new tab pops. */
  const showTab = (id: PanelId, shown: boolean): void => {
    setTab(id, shown);
    if (shown) scene.run(pop(tab(id), 1.12));
  };

  // Artifacts tab.
  const view = (): HTMLElement => panel("document");
  const setArtifact = (labels: ArtifactLabels, filled: boolean): void => {
    const element = view();
    element.dataset.artifact = filled ? "filled" : "empty";
    must(element, "[data-artifact-title]").textContent = labels.title;
    must(element, "[data-artifact-empty]").textContent = labels.empty;
    must(element, "[data-artifact-edit]").hidden = !labels.editable;
    const verdict = must(element, "[data-artifact-verdict]");
    verdict.textContent = labels.verdict ?? "";
    verdict.hidden = !labels.verdict;
  };
  /** Moves the artifact content out of the panel. Returns it, so a later step can put it back. */
  const takeArtifact = (): HTMLElement => {
    const holder = document.createElement("div");
    holder.append(...must(view(), "[data-artifact-content]").childNodes);
    return holder;
  };
  const putArtifact = (holder: HTMLElement): void => {
    must(view(), "[data-artifact-content]").replaceChildren(...holder.childNodes);
  };
  /** The agent saves the artifact: the panel fills block by block. */
  const fill = (at: number): void =>
    scene.at(at, () => {
      const element = view();
      element.dataset.artifact = "filled";
      scene.run(
        riseIn(
          all(element, "[data-artifact-content] [data-prose] > *"),
          6 * designPixel(root),
          0.35,
          0.05,
        ),
      );
    });

  // Diffs tab.
  const git = (): HTMLElement => panel("diffs");
  const list = fileList(scene, git);
  /** Removed lines and commit counts hide at zero, as the product hides them. */
  const setCount = (element: HTMLElement, prefix: string, value: number): void => {
    element.textContent = `${prefix}${value}`;
    element.hidden = value === 0;
  };
  /** The push badge counts the same commits as the count ahead of the target. */
  const pushBadge = (): HTMLElement => must(git(), '[data-git-action="push"] [data-badge]');
  const setAhead = (commits: number): void => {
    const element = git();
    must(element, "[data-ahead]").textContent = `${commits}`;
    must(element, "[data-counts]").hidden =
      commits === 0 && must(element, "[data-behind]").textContent === "0";
    setCount(pushBadge(), "", commits);
  };
  const ahead = (commits: number, at: number): void =>
    scene.at(at, () => {
      setAhead(commits);
      setUncommitted(0);
      for (const element of [must(git(), "[data-counts]"), pushBadge()])
        scene.run(pop(element, 1.35));
    });
  const setTotals = (files: readonly Lines[]): void => {
    const { add, del } = lineTotals(files);
    must(git(), "[data-total-add]").textContent = `+${add}`;
    setCount(must(git(), "[data-total-del]"), "-", del);
  };
  /** Counts the totals of the Diffs tab from their current values. */
  const totals = (files: readonly GitFile[], at: number): void => {
    const { add, del } = lineTotals(files);
    countTo(scene, must(git(), "[data-total-add]"), add, at, { prefix: "+" });
    const removed = must(git(), "[data-total-del]");
    scene.at(at, () => {
      if (removed.textContent === `-${del}`) return;
      setCount(removed, "-", del);
      scene.run(pop(removed));
    });
  };
  const fileCount = (tab: FileTab): HTMLElement => must(git(), `[data-file-count="${tab}"]`);
  const setFileCount = (tab: FileTab, count: number): void => setCount(fileCount(tab), "", count);
  /** The files of the Uncommitted changes tab. The next commit, which `ahead` shows, takes them. */
  const setUncommitted = (files: number): void => setFileCount("uncommitted", files);
  const uncommitted = (files: number, at: number): void =>
    scene.at(at, () => setUncommitted(files));
  /** Build time: the Diffs tab shows only `files`, or its empty state without files. */
  const showFiles = (files: readonly GitFile[]): void => {
    git().dataset.git = files.length > 0 ? "filled" : "empty";
    list.show(files.map((file) => file.path));
    setFileCount("branch", files.length);
    setTotals(files);
  };
  /** A new file appears in its place in the tree of the Diffs tab. The counts and totals add it. */
  const landFile = (path: string, at: number): void =>
    scene.at(at, () => {
      git().dataset.git = "filled";
      list.land(path);
      setFileCount("branch", list.shownPaths().length);
      setUncommitted(Number(fileCount("uncommitted").textContent) + 1);
      setTotals(list.shownLines());
      scene.run(pop(must(git(), "[data-total-add]")));
    });

  // CI Checks tab.
  /** Every check gets the same state. */
  const setChecks = (state: Checks, updated: string): void => {
    const element = panel("ci_checks");
    const rows = all(element, "[data-check]");
    element.dataset.checks = state;
    for (const row of rows) row.dataset.state = state === "passing" ? "success" : "pending";
    must(element, "[data-checks-summary]").textContent = `${rows.length} ${state}`;
    must(element, "[data-checks-updated]").textContent = updated;
    must(root, "[data-ci]").dataset.checks = state;
  };
  const checks = (state: Checks, updated: string, at: number): void =>
    scene.at(at, () => setChecks(state, updated));

  return {
    panel,
    setPanel,
    setTab,
    showTab,
    setArtifact,
    takeArtifact,
    putArtifact,
    fill,
    git,
    fileItem: list.item,
    setAhead,
    ahead,
    setFile: list.setFile,
    setTotals,
    fileLines: list.fileLines,
    totals,
    showFiles,
    setUncommitted,
    uncommitted,
    landFile,
    setChecks,
    checks,
  };
}
