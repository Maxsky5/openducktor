import {
  runBunAuditCli,
  runBunAuditJson,
  type AuditReporter,
  type AuditResult,
} from "./audit-utils";

const HIGH_SEVERITY_LEVELS = new Set(["high", "critical"]);

// Advisories that have no fixed release, in tools that never ship. Remove each one when a fix exists.
// GHSA-86w9-cpqp-85rv: only the Expo CLI uses node-forge, to build the mobile app.
// The tar advisories: every tar 7 release is affected, and the fix is in the new API of tar 8.
// Only electron-builder uses tar 7, to package the desktop app. Remove them when it uses tar 8.
const ACCEPTED_ADVISORY_IDS = [
  "GHSA-86w9-cpqp-85rv",
  "GHSA-25mm-r35j-6hgm",
  "GHSA-343g-5v7x-x325",
  "GHSA-3wwj-8j6r-q339",
  "GHSA-4pf9-5fpx-xmr6",
  "GHSA-5qxq-cgm8-6j7r",
  "GHSA-6wwr-g865-f46r",
  "GHSA-72fp-85cc-g945",
  "GHSA-7c32-79xj-j3jp",
  "GHSA-9239-v992-p74f",
  "GHSA-98v3-7xjr-fg83",
  "GHSA-9hmx-4f52-v64x",
  "GHSA-ffhw-4r4q-5cwv",
  "GHSA-gvrf-jx37-rjv5",
  "GHSA-hqgx-p3r3-2cfg",
  "GHSA-jmj2-9c5q-vw73",
  "GHSA-mhqm-9wj8-w7r4",
  "GHSA-mpg7-vg3p-wc3m",
  "GHSA-ph3c-p786-j4rp",
  "GHSA-qv2w-fc3h-pm27",
  "GHSA-rgjp-p5j7-w36x",
  "GHSA-wpwg-r92p-fjjh",
  "GHSA-xm6h-2993-3ch9",
];

const isAccepted = (url: string | undefined): boolean =>
  ACCEPTED_ADVISORY_IDS.some((id) => url?.toLowerCase().includes(id.toLowerCase()));

export const checkHighSeverityAdvisories = (
  parsed: AuditResult,
  reporter: AuditReporter = console,
): number => {
  const blockingAdvisories = Object.entries(parsed).flatMap(([pkg, advisories]) =>
    advisories
      .filter((advisory) => {
        const severity = advisory.severity?.toLowerCase();
        return Boolean(severity) && HIGH_SEVERITY_LEVELS.has(severity) && !isAccepted(advisory.url);
      })
      .map((advisory) => ({ pkg, advisory })),
  );

  if (blockingAdvisories.length === 0) {
    return 0;
  }

  reporter.error(
    `[deps:audit:high] Found ${blockingAdvisories.length} high/critical advisory item(s).`,
  );
  for (const { pkg, advisory } of blockingAdvisories) {
    const severity = advisory.severity?.toUpperCase() ?? "UNKNOWN";
    const title = advisory.title ?? "(no title)";
    const url = advisory.url ?? "(no advisory URL)";
    const range = advisory.vulnerable_versions ?? "(no vulnerable range provided)";
    reporter.error(`[deps:audit:high] ${severity} ${pkg}: ${title}`);
    reporter.error(`[deps:audit:high] advisory=${url} vulnerable=${range}`);
  }

  return 1;
};

if (import.meta.main) {
  runBunAuditCli(() => {
    const { parsed } = runBunAuditJson("[deps:audit:high]");
    return checkHighSeverityAdvisories(parsed);
  });
}
