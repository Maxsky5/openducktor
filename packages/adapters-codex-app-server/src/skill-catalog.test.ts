import { describe, expect, test } from "bun:test";
import { toCodexSkillCatalog } from "./skill-catalog";

describe("Codex skill catalog mapping", () => {
  test("maps enabled skills and filters disabled skills", () => {
    expect(
      toCodexSkillCatalog({
        data: [
          {
            cwd: "/repo",
            skills: [
              {
                name: "zeta",
                path: "/skills/zeta/SKILL.md",
                description: "Zeta skill",
                scope: "repo",
                enabled: true,
              },
              {
                name: "disabled",
                path: "/skills/disabled/SKILL.md",
                description: "Disabled skill",
                scope: "repo",
                enabled: false,
              },
              {
                name: "alpha",
                path: "/user-skills/alpha/SKILL.md",
                description: "Alpha skill",
                scope: "user",
                enabled: true,
              },
            ],
            errors: [],
          },
        ],
      }),
    ).toEqual({
      skills: [
        {
          id: "/user-skills/alpha/SKILL.md",
          name: "alpha",
          path: "/user-skills/alpha/SKILL.md",
          title: undefined,
          displayName: undefined,
          description: "Alpha skill",
        },
        {
          id: "/skills/zeta/SKILL.md",
          name: "zeta",
          path: "/skills/zeta/SKILL.md",
          title: undefined,
          displayName: undefined,
          description: "Zeta skill",
        },
      ],
    });
  });

  test("rejects duplicate skill IDs", () => {
    expect(() =>
      toCodexSkillCatalog({
        data: [
          {
            cwd: "/repo",
            skills: [
              {
                name: "review",
                path: "/skills/review/SKILL.md",
                scope: "repo",
                description: "Review",
                enabled: true,
              },
              {
                name: "duplicate-review",
                path: "/skills/review/SKILL.md",
                scope: "repo",
                description: "Duplicate review",
                enabled: true,
              },
            ],
            errors: [],
          },
        ],
      }),
    ).toThrow("Duplicate skill id: /skills/review/SKILL.md");
  });
});
