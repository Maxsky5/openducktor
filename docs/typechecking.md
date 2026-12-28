# Type checking

## Required commands

Run `bun run typecheck` from the repository root. The root keeps `bun run --workspaces typecheck`, so local development, `.husky/pre-commit`, and the Linux, macOS, and Windows jobs in `.github/workflows/ci.yml` use the same workspace scripts. The MCP publish workflow also uses its workspace script. A checker failure fails the workspace runner and its caller.

Each workspace lists the projects that it checks in the `typecheck` script of its `package.json`. Keep the explicit project paths. The repository has no root `tsconfig.json`. For a single workspace, run `bun run --filter <workspace-name> typecheck`. [Root scripts](../package.json)

Some workspaces need different compiler settings for different inputs. The mobile app checks its app sources without DOM types and uses separate projects for its tests and tools. Frontend core also checks Expo compatibility. The workflows test project checks its compile-only public contract tests. The host uses `tsconfig.build.json` for its build. [Mobile scripts](../apps/mobile/package.json), [Frontend core scripts](../packages/frontend-core/package.json), [Workflows scripts](../packages/workflows/package.json), [Host scripts](../packages/host/package.json)

## Compiler versions and limits

Use the Bun version in the root manifest's `packageManager` field. GitHub Actions reads the same field. [Root package manifest](../package.json)

Bun `1.5.0` uses TypeScript `7.1.2` and its standard library declarations. The root pins the same TypeScript version for declaration builds and editor tooling.

Bun `1.4.5` and later include fixes for stalled inference, missed loop diagnostics, and false errors. Use a stable Bun release for repository checks. [Bun PR #45217](https://github.com/oven-sh/bun/pull/45217)

When a compiler hangs, crashes, or disagrees with the matching TypeScript version, keep the failure visible. Record the failing configuration and a small reproduction for upstream. A temporary `tsc -p <config> --noEmit` comparison can help diagnose it. It is not a second required standalone gate.

The [Bun checker contract](https://bun.com/docs/runtime/check) states that `bun check` only checks types. It does not emit JavaScript, declarations, source maps, or `.tsbuildinfo`. It does not read or reuse TypeScript's `.tsbuildinfo` caches. Use `tsc` to generate declarations for packages that export a library API.

Bun upgrades can change compiler behavior even when the installed `typescript` package does not change. After an upgrade, inspect `bun -p process.versions.typescript` and align the root TypeScript version. Run all five repository checks, compare all standalone configurations when compiler behavior changes, and check published declaration output. Editors must continue to use a TypeScript 7 language service as described in [Contributing](../CONTRIBUTING.md#local-tooling-reference).

## Astro exception

The website keeps `astro check --minimumFailingSeverity warning` as its required `typecheck` script. Both warnings and errors must fail. A plain TypeScript check cannot replace Astro template diagnostics.

The installed `@astrojs/check` `0.9.10` accepts TypeScript 5 or 6. The installed `@astrojs/language-server` `2.17.1` rejects TypeScript 7 because it has no JavaScript compiler API. Keep the website's workspace-local TypeScript `^6.0.0` dependency. Do not replace it with the root compiler, a custom compiler bridge, a dependency patch, or a fork. A TypeScript 7 upgrade for Astro needs official upstream support and is outside this migration. See [Astro's rejection](https://github.com/withastro/astro/pull/17345) and [compatibility tracking](https://github.com/withastro/roadmap/discussions/1321).

## Next.js build check

The docs website runs `bun check -p tsconfig.json` as its required `typecheck` script, like the other workspaces. Its `next build` also checks types. Next.js needs the TypeScript JavaScript API for that check, which TypeScript 7 does not have. Keep the docs website's workspace-local TypeScript `^6.0.0` dependency for the build. Do not turn off the build check or replace it with a custom compiler bridge.

## Parallelism and verification

Each `typecheck` script passes `--incremental --threads=2` to `bun check`. [The toolchain contract test](../scripts/toolchain-contract.test.ts) rejects a command without these flags.

- `--incremental` saves the results in `*.bun-check.tsbuildinfo` files, which Git ignores. The next run checks only the files that a change can affect, and reports the saved errors of the other files. The first run in a new worktree checks every file. CI starts without these files, so it also checks every file.
- For some recursive types and for arrays without a type annotation, an incremental check can report other errors than a full check. When a local result differs from CI, run the `bun check` command of that project with `--force`.
- `--threads=2` limits the load on a computer that several agents share. The default is one thread per CPU core for each workspace, and the root command checks several workspaces at the same time. More threads end sooner on an idle computer, but they repeat work: a check of every file used about 66 seconds of CPU time with 18 threads and 42 seconds with two.

Compare the CPU time, not only the duration, before you change these flags. See [incremental checks](https://bun.com/docs/runtime/check#incremental-checks).

See [migration verification](verification/bun-check-migration.md) for local comparison results, failure probes, declaration output checks, and hosted CI evidence.
