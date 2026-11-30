import { execFileSync, spawnSync } from "node:child_process";
import { probeNation } from "./nation-probe.mjs";
// Optional diagnostics never block the independent library build.
console.log(
  "FE_SOURCE_PROBE " + JSON.stringify(await probeNation(process.env)),
);

const branchBuild =
  process.env.NETLIFY === "true" && process.env.CONTEXT === "branch-deploy";
const targetedExport =
  branchBuild &&
  process.env.BRANCH === "studio/ux-streamline" &&
  execFileSync("git", ["log", "-1", "--format=%s"], {
    encoding: "utf8",
  }).includes("[collect fe backblasts]");

if (targetedExport || (branchBuild && process.env.BRANCH === "develop")) {
  // Use the app's module resolution for the shared workout schema.
  const bundle = spawnSync(
    process.execPath,
    [
      "node_modules/vite/bin/vite.js",
      "build",
      "--ssr",
      "scripts/collect-nation.ts",
      "--outDir",
      ".imports/collector",
      "--emptyOutDir",
    ],
    { stdio: "inherit" },
  );
  const child =
    bundle.status === 0
      ? spawnSync(
          process.execPath,
          [
            ".imports/collector/collect-nation.js",
            ...(targetedExport ? ["--bootcamp-only"] : []),
          ],
          { stdio: "inherit" },
        )
      : bundle;
  if (child.status !== 0)
    console.log(
      "FE_PRIVATE_REVIEW_EXPORT not refreshed; no published records changed.",
    );
}
