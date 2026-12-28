import { nodeVersion } from "./site";

/** The questions and answers of the FAQ section. */
export const FAQS = [
  {
    question: "Is OpenDucktor free?",
    answer:
      "Yes. The source is on GitHub under the Apache License 2.0. You do not need an OpenDucktor account.",
  },
  {
    question: "Does OpenDucktor include model access?",
    answer:
      "No. OpenDucktor runs the coding agent that you install: OpenCode, Codex, Claude Code, or Antigravity. The agent uses its own sign-in, and your provider charges you as usual. The Usage page shows the tokens of each agent and their estimated cost at API rates.",
  },
  {
    question: "Where do my tasks and code go?",
    answer:
      "Tasks and their documents stay in a SQLite database on your computer. Your coding agent sends prompts and code to the model provider that you set up. The mobile app connects to that computer. Its Android QR scanner uses Google ML Kit, which collects diagnostics and usage analytics. Read the mobile privacy policy for details.",
  },
  {
    question: "Can agents merge code without me?",
    answer:
      "The workflow cannot. A task goes to Done when you approve a direct merge, when a pull request that was merged on GitHub, GitLab, or Azure DevOps closes it, or when you close the task yourself. Autopilot can start agents and open a pull request. It cannot approve or merge.",
  },
  {
    question: "Must every task go through every step?",
    answer:
      "No. In the built-in workflow, a feature needs a spec and a plan, and a task or a bug can go straight to the Builder. You can skip the QA review and approve the task. To change the steps, design your own workflow on the Workflows page.",
  },
  {
    question: "Which Git hosts work with pull requests?",
    answer:
      "GitHub, through the GitHub CLI, GitLab.com and self-managed GitLab 17.4 or later, and Azure DevOps. Direct merges work in any local Git repository. Bitbucket is not supported.",
  },
  {
    question: "Which operating systems are supported?",
    answer: `macOS, Windows, and Linux. The desktop app is for macOS on Apple silicon or Intel, Windows x64, and Linux x64. The browser version runs on macOS, Windows, and Linux with Node.js ${nodeVersion} or later.`,
  },
  {
    question: "Can I use it from my phone or another computer?",
    answer:
      "Yes. Turn on Remote control in Settings, and pair the mobile app, another desktop app, or a browser. The agents still run on your computer, so keep OpenDucktor open there. Use a trusted private network, such as your home network or Tailscale, and do not expose OpenDucktor to the public internet.",
  },
  {
    question: "Can my team use the same setup?",
    answer:
      "Yes. You can save the models, the prompts, the actions, and the custom workflows of a repository in Git. Each teammate reviews them and trusts the checkout once. Tasks and sessions stay on the computer of each person.",
  },
];
