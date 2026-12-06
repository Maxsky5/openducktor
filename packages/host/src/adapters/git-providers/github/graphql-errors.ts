import { z } from "zod";

/** The `errors` list of a GitHub GraphQL response. */
export const githubGraphqlErrorsSchema = z
  .array(
    z.object({
      type: z.string().optional(),
      path: z.array(z.union([z.string(), z.number()])).optional(),
      message: z.string(),
    }),
  )
  .optional();

/** GitHub's own answer, as the only error, that nothing exists at `path`, such as `repository/issue`. */
export const isGithubGraphqlNotFound = (
  errors: z.infer<typeof githubGraphqlErrorsSchema>,
  path: string,
): boolean =>
  errors?.length === 1 && errors[0]?.type === "NOT_FOUND" && errors[0].path?.join("/") === path;
