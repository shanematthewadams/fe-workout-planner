import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fetchNation } from "./nation-adapter.ts";
import { extractSections, sourceSchema } from "./catalog-import.ts";
async function readData(name: string) {
  return JSON.parse(await readFile(resolve("data", `${name}.json`), "utf8"));
}

async function main() {
  const bootcampOnly = process.argv.includes("--bootcamp-only");
  if (
    process.env.NETLIFY !== "true" ||
    process.env.CONTEXT !== "branch-deploy" ||
    process.env.BRANCH !== (bootcampOnly ? "studio/ux-streamline" : "develop")
  )
    return;
  const approved = await readData("source-permissions");
  if (approved.feBackblasts?.approved !== true)
    throw Error("Approval not recorded");

  const endDate = new Date().toISOString().slice(0, 10);
  const options = {
    token: process.env.F3_NATION_TOKEN?.trim() ?? "",
    regionId: Number(process.env.F3_REGION_ID),
    startDate: new Date(Date.now() - (bootcampOnly ? 180 : 120) * 86400000)
      .toISOString()
      .slice(0, 10),
    endDate,
  };
  let rows: Awaited<ReturnType<typeof fetchNation>> = [];
  if (bootcampOnly) {
    const [directory, schedule] = await Promise.all([
      readData("ao-nation"),
      readData("ao-official"),
    ]);
    if (options.regionId !== directory.regionId)
      throw Error("The configured Nation region does not match The FE.");
    const bootcamps = new Set(
      (schedule as { id: string; sessions: { format: string }[] }[])
        .filter(
          (ao) =>
            ao.sessions.length &&
            ao.sessions.every((session) => session.format === "Bootcamp"),
        )
        .map((ao) => ao.id),
    );
    const aos = (
      directory.aos as { localId: string; nationOrgId: number }[]
    ).filter((ao) => bootcamps.has(ao.localId));
    if (!aos.length) throw Error("No FE bootcamp AOs matched the directory.");
    for (const ao of aos)
      rows.push(...(await fetchNation({ ...options, aoId: ao.nationOrgId })));
  } else rows = await fetchNation(options);
  const candidates = [];
  let rejected = 0;
  const content = new Set();
  for (const r of rows) {
    const sections = extractSections(r.backblast ?? "");
    // Fail closed; private or unrelated text inside a workout section requires separate manual handling.
    const body = sections.map((s) => s.text).join("\n");
    const personal =
      /\b(prayer|prayers|praying|cancer|diagnos\w*|hospital\w*|surger\w*|chemotherap\w*|obituary|phone|email|announcements?|moleskin|cot)\b|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|<@[A-Z0-9]+>/i;
    if (
      !sections.some((s) => s.kind === "thang") ||
      personal.test(body) ||
      sections.length > 3 ||
      new Set(sections.map((s) => s.kind)).size !== sections.length
    ) {
      rejected++;
      continue;
    }
    const hash = createHash("sha256")
      .update(body.toLowerCase().replace(/\s+/g, " ").trim())
      .digest("hex");
    if (content.has(hash)) continue;
    content.add(hash);
    const source = sourceSchema.parse({
      sourceId: `f3nation:event:${r.id}`,
      url: `https://api.f3nation.com/v1/event-instance/id/${r.id}`,
      title:
        (r.name || r.org?.name || "Regional workout").slice(0, 130) +
        " · " +
        (r.startDate?.slice(0, 10) ?? "date unknown"),
      ao: r.org?.name,
      eventDate: r.startDate?.slice(0, 10),
      sections,
      reuse: { basis: "permission", evidence: approved.feBackblasts.evidence },
      issues: [
        "Q not resolved from source; no attendance inference",
        "Source API link may require F3 Nation access",
      ],
      privacyReviewed: false,
    });
    candidates.push(source);
  }
  const target = resolve(".netlify/blobs/deploy/fe-review");
  await mkdir(target, { recursive: true });
  await writeFile(
    resolve(target, "candidates.json"),
    JSON.stringify(candidates, null, 2),
    { mode: 0o600 },
  );
  console.log(
    "FE_PRIVATE_REVIEW_EXPORT " +
      JSON.stringify({
        candidates: candidates.length,
        excluded: rejected,
        scope: bootcampOnly ? "FE bootcamp AOs" : "FE",
        published: 0,
      }),
  );
}
main().catch((error: unknown) => {
  const httpStatus =
    error instanceof Error
      ? /^F3 Nation read failed \((\d{3})\)/.exec(error.message)?.[1]
      : undefined;
  if (httpStatus) console.error("FE_PRIVATE_REVIEW_HTTP_STATUS " + httpStatus);
  console.error(
    "FE_PRIVATE_REVIEW_EXPORT unavailable; existing published catalog unchanged.",
  );
  process.exitCode = 1;
});
