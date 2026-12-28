import { compare, prerelease, valid } from "semver";
import { Effect } from "effect";
import { z } from "zod";
import { runElectronEffect } from "../../effect/electron-boundary";
import {
  ElectronOperationError,
  type ElectronOperationErrorAggregate,
  ElectronValidationError,
  type ElectronValidationErrorAggregate,
  errorMessage,
} from "../../effect/electron-errors";

/** The fetch call that the release source makes. */
type ReleaseFetch = (input: string, init: RequestInit) => Promise<Response>;

export type GitHubRelease = {
  prerelease: boolean;
  tagName: string;
  version: string;
};

export type GitHubReleaseSource = {
  resolve(channel: string | null): Promise<GitHubRelease>;
};

type GitHubReleaseSourceOptions = {
  fetch: ReleaseFetch;
  owner: string;
  repo: string;
};

const apiHeaders = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
};

const GITHUB_RELEASE_REQUEST_TIMEOUT_MS = 15_000;

const MISSING_TAG_NAME = { error: "GitHub release has no tag_name." };
const githubReleaseSchema = z.object(
  {
    tag_name: z.string(MISSING_TAG_NAME).min(1, MISSING_TAG_NAME),
    prerelease: z.boolean({ error: "GitHub release has no valid prerelease." }),
  },
  { error: "GitHub release is not an object." },
);
const githubReleasePageSchema = z.array(z.unknown());

type GitHubReleaseParse = ReturnType<typeof githubReleaseSchema.safeParse>;

const readRelease = (
  release: GitHubReleaseParse,
): Effect.Effect<Omit<GitHubRelease, "version">, ElectronValidationError> => {
  if (!release.success) {
    return Effect.fail(
      new ElectronValidationError({
        operation: "electron.update.parse-github-release",
        message: release.error.issues[0]?.message ?? release.error.message,
        cause: release.error,
      }),
    );
  }
  return Effect.succeed({ prerelease: release.data.prerelease, tagName: release.data.tag_name });
};

const parseRelease = (
  parsed: GitHubReleaseParse,
): Effect.Effect<GitHubRelease, ElectronValidationErrorAggregate> =>
  Effect.gen(function* () {
    const release = yield* readRelease(parsed);
    const { tagName } = release;
    const version = valid(tagName);
    if (!version) {
      return yield* Effect.fail(
        new ElectronValidationError({
          operation: "electron.update.parse-github-release-version",
          message: `GitHub release ${tagName} is not a valid OpenDucktor version.`,
          field: "tag_name",
          details: { tagName },
        }),
      );
    }
    return { ...release, version };
  });

const parseReleasePage = (
  items: z.output<typeof githubReleasePageSchema>,
): Effect.Effect<GitHubRelease[], ElectronValidationError> =>
  Effect.gen(function* () {
    const releases: GitHubRelease[] = [];
    for (const item of items) {
      const release = yield* readRelease(githubReleaseSchema.safeParse(item));
      const version = valid(release.tagName);
      if (version) {
        releases.push({ ...release, version });
      }
    }
    return releases;
  });

const fetchReleaseJson = (
  fetch: ReleaseFetch,
  url: string,
  description: string,
): Effect.Effect<{ response: Response; value: unknown }, ElectronOperationErrorAggregate> => {
  const signal = AbortSignal.timeout(GITHUB_RELEASE_REQUEST_TIMEOUT_MS);
  return Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, { headers: apiHeaders, signal });
      if (!response.ok) {
        throw new ElectronOperationError({
          operation: "electron.update.fetch-github-release",
          message: `${description} returned HTTP ${response.status}.`,
          details: { status: response.status, url },
        });
      }
      const value: unknown = await response.json();
      return { response, value };
    },
    catch: (cause) => {
      if (cause instanceof ElectronOperationError) {
        return cause;
      }
      return new ElectronOperationError({
        operation: "electron.update.fetch-github-release",
        message: signal.aborted ? `${description} timed out.` : errorMessage(cause),
        cause,
        details: { url },
      });
    },
  });
};

const hasNextPage = (response: Response): boolean =>
  response.headers
    .get("link")
    ?.split(",")
    .some((link) => /;\s*rel="next"\s*$/.test(link)) ?? false;

const matchesChannel = (release: GitHubRelease, channel: string): boolean => {
  if (!release.prerelease) {
    return false;
  }
  const identifiers = prerelease(release.version);
  return identifiers?.[0]?.toString() === channel;
};

const resolvePrerelease = (
  fetch: ReleaseFetch,
  releasesUrl: string,
  channel: string,
): Effect.Effect<
  GitHubRelease,
  ElectronOperationErrorAggregate | ElectronValidationErrorAggregate
> =>
  Effect.gen(function* () {
    let page = 1;
    let selected: GitHubRelease | undefined;

    while (true) {
      const { response, value } = yield* fetchReleaseJson(
        fetch,
        `${releasesUrl}?per_page=100&page=${page}`,
        "GitHub releases request",
      );
      const parsedPage = githubReleasePageSchema.safeParse(value);
      if (!parsedPage.success) {
        return yield* Effect.fail(
          new ElectronValidationError({
            operation: "electron.update.parse-github-releases",
            message: "GitHub releases response is not an array.",
            field: "releases",
            cause: parsedPage.error,
          }),
        );
      }
      const releases = yield* parseReleasePage(parsedPage.data);
      for (const release of releases) {
        if (
          matchesChannel(release, channel) &&
          (!selected || compare(release.version, selected.version) > 0)
        ) {
          selected = release;
        }
      }
      if (!hasNextPage(response)) {
        break;
      }
      page += 1;
    }

    if (!selected) {
      return yield* Effect.fail(
        new ElectronOperationError({
          operation: "electron.update.resolve-github-prerelease",
          message: `GitHub has no ${channel} OpenDucktor release.`,
          details: { channel },
        }),
      );
    }
    return selected;
  });

export const createGitHubReleaseSource = ({
  fetch,
  owner,
  repo,
}: GitHubReleaseSourceOptions): GitHubReleaseSource => {
  const releasesUrl = `https://api.github.com/repos/${owner}/${repo}/releases`;
  return {
    resolve: (channel) =>
      runElectronEffect(
        channel !== null
          ? resolvePrerelease(fetch, releasesUrl, channel)
          : Effect.gen(function* () {
              const { value } = yield* fetchReleaseJson(
                fetch,
                `${releasesUrl}/latest`,
                "Latest GitHub release request",
              );
              const release = yield* parseRelease(githubReleaseSchema.safeParse(value));
              if (release.prerelease) {
                return yield* Effect.fail(
                  new ElectronValidationError({
                    operation: "electron.update.validate-latest-github-release",
                    message: `GitHub latest release ${release.tagName} is unexpectedly a prerelease.`,
                    field: "prerelease",
                    details: { tagName: release.tagName },
                  }),
                );
              }
              return release;
            }),
      ),
  };
};
