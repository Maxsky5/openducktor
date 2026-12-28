import { packageManager } from "../package.json";

/**
 * Bun before 1.5 has no linter. There, `bun lint` runs the `lint` script again, which never ends.
 * This check runs before that script and stops an older version.
 */
const requiredVersion = packageManager.replace(/^bun@/u, "");

if (!Bun.semver.satisfies(Bun.version, `>=${requiredVersion}`)) {
  console.error(
    `This repository needs Bun ${requiredVersion} or later, and this is Bun ${Bun.version}. Run \`bun upgrade\`, then run the command again.`,
  );
  process.exit(1);
}
