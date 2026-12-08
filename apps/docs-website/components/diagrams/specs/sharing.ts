import { FileCode2, GitPullRequest, ListChecks, ShieldCheck } from "lucide-react";
import { chainDiagram } from "../chain";

/** How a team shares settings and workflows: files in the repository, then trust on each host. */
export const teamSharing = chainDiagram({
  name: "team-sharing",
  label:
    "Sharing has four steps. You save settings and workflows as files in the repository. You commit and push them, and other people pull them with Git. Each person reviews the files and trusts the checkout in Repository Settings. New tasks and sessions then use the repository values, and a local value wins over a repository value.",
  steps: [
    {
      id: "save",
      title: "Save in repository",
      text: ".openducktor.json and .openducktor/workflows",
      Icon: FileCode2,
      next: { label: "Commit" },
    },
    {
      id: "git",
      title: "Share with Git",
      text: "Push, then others pull",
      Icon: GitPullRequest,
      next: { label: "Review" },
    },
    {
      id: "trust",
      title: "Trust the checkout",
      text: "Once on each host",
      Icon: ShieldCheck,
      tone: "system",
      next: { label: "Applies" },
    },
    {
      id: "use",
      title: "New work uses them",
      text: "A local value wins",
      Icon: ListChecks,
      tone: "result",
    },
  ],
  heights: { wide: 104, narrow: 76 },
  edge: { still: true },
});
