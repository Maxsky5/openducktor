import type { PullRequestReviewActivity } from "@openducktor/contracts";
import { Effect } from "effect";
import { z } from "zod";
import { toHostValidationError } from "../../../../effect/host-errors";
import {
  type GithubGraphqlVariable,
  type GithubReviewReadInput,
  runReviewGraphql,
} from "./graphql";
import {
  actorSchema,
  optionalTextSchema,
  pageInfoSchema,
  parseGithubJson,
  toNullableText,
} from "./payload";
import { type GithubReviewCommentLineRange, parseGithubReviewCommentContent } from "./suggestions";

type ReviewThreadCommentsCursor = {
  threadId: string;
  cursor: string;
};

type ParsedReviewThreadsPage = {
  comments: PullRequestReviewActivity[];
  openThreadIds: string[];
  nextThreadsCursor: string | null;
  commentPageCursors: ReviewThreadCommentsCursor[];
  reviewIdsWithComments: string[];
};

type ParsedReviewThreadComment = {
  activity: PullRequestReviewActivity;
  reviewId: string | null;
};

const REVIEW_THREAD_COMMENT_FIELDS = `
  id
  author {
    login
    avatarUrl(size: 64)
  }
  body
  pullRequestReview {
    id
  }
  diffHunk
  url
  createdAt
  updatedAt
  path
  line
  startLine
  originalLine
  originalStartLine
`;

const REVIEW_THREADS_QUERY = `
query PullRequestReviewThreads(
  $owner: String!
  $name: String!
  $number: Int!
  $threadsCursor: String
) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $threadsCursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          comments(first: 100) {
            pageInfo {
              hasNextPage
              endCursor
            }
            nodes {
              ${REVIEW_THREAD_COMMENT_FIELDS}
            }
          }
        }
      }
    }
  }
}
`;

const REVIEW_THREAD_COMMENTS_QUERY = `
query PullRequestReviewThreadComments($threadId: ID!, $commentsCursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread {
      id
      isResolved
      comments(first: 100, after: $commentsCursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          ${REVIEW_THREAD_COMMENT_FIELDS}
        }
      }
    }
  }
}
`;

const optionalLineSchema = z.number().int().positive().nullable().optional();
const pullRequestReviewSchema = z
  .object({ id: z.string().min(1) })
  .nullable()
  .optional();
const reviewThreadCommentSchema = z.object({
  id: z.string().min(1),
  author: actorSchema,
  body: z.string(),
  pullRequestReview: pullRequestReviewSchema,
  diffHunk: optionalTextSchema,
  url: optionalTextSchema,
  createdAt: optionalTextSchema,
  updatedAt: optionalTextSchema,
  path: optionalTextSchema,
  line: optionalLineSchema,
  startLine: optionalLineSchema,
  originalLine: optionalLineSchema,
  originalStartLine: optionalLineSchema,
});
const reviewThreadSchema = z.object({
  id: z.string().min(1),
  isResolved: z.boolean(),
  comments: z.object({
    pageInfo: pageInfoSchema,
    nodes: z.array(reviewThreadCommentSchema),
  }),
});
const reviewThreadsResponseSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({
        reviewThreads: z.object({
          pageInfo: pageInfoSchema,
          nodes: z.array(reviewThreadSchema),
        }),
      }),
    }),
  }),
});
const reviewThreadCommentsResponseSchema = z.object({
  data: z.object({ node: reviewThreadSchema }),
});

type GithubReviewThread = z.output<typeof reviewThreadSchema>;
type GithubReviewThreadComment = z.output<typeof reviewThreadCommentSchema>;

const nextPageCursor = (pageInfo: z.output<typeof pageInfoSchema>): string | null =>
  pageInfo.hasNextPage ? pageInfo.endCursor : null;

const toLineRange = (
  startLine: number | null,
  endLine: number | null,
): GithubReviewCommentLineRange | null =>
  endLine === null ? null : { startLine: startLine ?? endLine, endLine };

const toReviewThreadComment = (
  comment: GithubReviewThreadComment,
  threadId: string,
  isResolved: boolean,
): ParsedReviewThreadComment | null => {
  const patch = toNullableText(comment.diffHunk);
  const currentLine = comment.line ?? null;
  const originalLine = comment.originalLine ?? null;
  const line = currentLine ?? originalLine;
  const lineRanges = [
    toLineRange(comment.originalStartLine ?? null, originalLine),
    toLineRange(comment.startLine ?? null, currentLine),
  ].filter((lineRange): lineRange is GithubReviewCommentLineRange => lineRange !== null);
  const content = parseGithubReviewCommentContent({
    body: comment.body,
    diffHunk: patch,
    lineRanges,
  });
  if (!content.body && content.suggestionPatches.length === 0) {
    return null;
  }
  return {
    activity: {
      id: comment.id,
      author: toNullableText(comment.author?.login),
      authorAvatarUrl: toNullableText(comment.author?.avatarUrl),
      body: content.body,
      patch,
      suggestionPatches: content.suggestionPatches,
      suggestionWarning: content.suggestionWarning,
      url: toNullableText(comment.url),
      createdAt: toNullableText(comment.createdAt),
      updatedAt: toNullableText(comment.updatedAt),
      path: toNullableText(comment.path),
      line,
      threadId,
      isResolved,
      source: "review_thread",
    },
    reviewId: comment.pullRequestReview?.id ?? null,
  };
};

const parseThread = (thread: GithubReviewThread) => {
  const comments: PullRequestReviewActivity[] = [];
  const reviewIdsWithComments: string[] = [];
  for (const comment of thread.comments.nodes) {
    const normalized = toReviewThreadComment(comment, thread.id, thread.isResolved);
    if (normalized) {
      comments.push(normalized.activity);
      if (normalized.reviewId) {
        reviewIdsWithComments.push(normalized.reviewId);
      }
    }
  }
  return {
    comments,
    isResolved: thread.isResolved,
    nextCommentsCursor: nextPageCursor(thread.comments.pageInfo),
    reviewIdsWithComments,
    threadId: thread.id,
  };
};

const parseReviewThreadsPage = (payload: string): ParsedReviewThreadsPage => {
  const response = parseGithubJson(
    payload,
    "pull request review threads",
    reviewThreadsResponseSchema,
  );
  const { reviewThreads } = response.data.repository.pullRequest;
  const comments: PullRequestReviewActivity[] = [];
  const openThreadIds: string[] = [];
  const commentPageCursors: ReviewThreadCommentsCursor[] = [];
  const reviewIdsWithComments: string[] = [];
  for (const thread of reviewThreads.nodes) {
    const parsedThread = parseThread(thread);
    comments.push(...parsedThread.comments);
    reviewIdsWithComments.push(...parsedThread.reviewIdsWithComments);
    if (!parsedThread.isResolved) {
      openThreadIds.push(parsedThread.threadId);
    }
    if (parsedThread.nextCommentsCursor) {
      commentPageCursors.push({
        threadId: parsedThread.threadId,
        cursor: parsedThread.nextCommentsCursor,
      });
    }
  }
  return {
    comments,
    openThreadIds,
    nextThreadsCursor: nextPageCursor(reviewThreads.pageInfo),
    commentPageCursors,
    reviewIdsWithComments,
  };
};

const parseReviewThreadCommentsPage = (payload: string) => {
  const response = parseGithubJson(
    payload,
    "pull request review thread comments",
    reviewThreadCommentsResponseSchema,
  );
  return parseThread(response.data.node);
};

export const loadGithubReviewThreads = (input: GithubReviewReadInput) =>
  Effect.gen(function* () {
    const comments: PullRequestReviewActivity[] = [];
    const openThreadIds = new Set<string>();
    const reviewIdsWithComments = new Set<string>();
    let threadsCursor: string | null = null;

    do {
      const variables: GithubGraphqlVariable[] = [
        { flag: "-f", name: "owner", value: input.repository.owner },
        { flag: "-f", name: "name", value: input.repository.name },
        { flag: "-F", name: "number", value: input.pullRequestNumber },
      ];
      if (threadsCursor) {
        variables.push({ flag: "-f", name: "threadsCursor", value: threadsCursor });
      }
      const payload = yield* runReviewGraphql(
        input,
        REVIEW_THREADS_QUERY,
        variables,
        "github.review_threads",
      );
      const page = yield* Effect.try({
        try: () => parseReviewThreadsPage(payload),
        catch: toHostValidationError,
      });
      comments.push(...page.comments);
      for (const reviewId of page.reviewIdsWithComments) {
        reviewIdsWithComments.add(reviewId);
      }
      for (const threadId of page.openThreadIds) {
        openThreadIds.add(threadId);
      }

      for (const commentPage of page.commentPageCursors) {
        let commentsCursor: string | null = commentPage.cursor;
        while (commentsCursor) {
          const commentsPayload: string = yield* runReviewGraphql(
            input,
            REVIEW_THREAD_COMMENTS_QUERY,
            [
              { flag: "-f", name: "threadId", value: commentPage.threadId },
              { flag: "-f", name: "commentsCursor", value: commentsCursor },
            ],
            "github.review_threads",
          );
          const parsedCommentsPage: ReturnType<typeof parseThread> = yield* Effect.try({
            try: () => parseReviewThreadCommentsPage(commentsPayload),
            catch: toHostValidationError,
          });
          comments.push(...parsedCommentsPage.comments);
          for (const reviewId of parsedCommentsPage.reviewIdsWithComments) {
            reviewIdsWithComments.add(reviewId);
          }
          commentsCursor = parsedCommentsPage.nextCommentsCursor;
        }
      }

      threadsCursor = page.nextThreadsCursor;
    } while (threadsCursor);

    return {
      comments,
      reviewIdsWithComments,
      summary: { openCount: openThreadIds.size },
    };
  });
