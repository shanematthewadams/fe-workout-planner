import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fetchNation } from "./nation-adapter.ts";
import {
  extractSections,
  sourceSchema,
  type RecordEntry,
  type Source,
} from "./catalog-import.ts";
async function readData(name: string) {
  return JSON.parse(await readFile(resolve("data", `${name}.json`), "utf8"));
}

const patternRules = {
  ladder:
    /\b(?:ladder|pyramid|ascending|descending|11s|elevens)\b|\b5\s*[-,]\s*10\s*[-,]\s*15\b/i,
  sharedWork: /\b(?:dora|partner|partners|team totals?|teams of|tag team)\b/i,
  timedWork:
    /\b(?:tabata|emom|amrap|timer|intervals?)\b|\b\d+\s*(?:seconds?|minutes?|secs?)\s+(?:on|off|work|rest)\b/i,
  stations: /\b(?:stations?|corners?|cones?|rotate|rotation)\b/i,
  games: /\b(?:cards?|decks?|dice|poker|bingo|music|songs?|playlist)\b/i,
  coupons: /\b(?:coupons?|cinder blocks?|blockees?|rifle carr\w*)\b/i,
  fixedSpace:
    /\b(?:stairs|bleachers|track|hill|parking (?:spot|space|line)s?|curbs?|playground)\b/i,
  core: /\b(?:core|lbcs?|flutter kicks?|planks?|big boys?)\b/i,
};

function workoutText(source: Source, mainOnly = false) {
  return source.sections
    .filter((part) => !mainOnly || part.kind === "thang")
    .map((part) => part.text)
    .join("\n");
}

async function writeBootcampShortlist(target: string, candidates: Source[]) {
  const reviewed = (await readData("regional-review")) as RecordEntry[];
  const reviewedIds = new Set(reviewed.map((entry) => entry.sourceId));
  const normalized = (content: string) =>
    content
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const reviewedContent = new Set(
    reviewed.map((entry) => normalized(workoutText(entry.source, true))),
  );
  const eligible = candidates.flatMap((source) => {
    const main = workoutText(source, true);
    const titleAndMain = (source.title + "\n" + main)
      .replace(
        /\b(?:no|without|skip)\s+(?:any\s+)?(?:runs?|running|jogs?|sprints?)\b/gi,
        "",
      )
      .replace(
        /\b(?:running total|run the (?:clock|timer)|run through)\b/gi,
        "",
      );
    if (
      reviewedIds.has(source.sourceId) ||
      reviewedContent.has(normalized(main)) ||
      !/\d/.test(main) ||
      main.length < 100 ||
      /\b(?:run|runs|running|ran|jog\w*|sprint\w*|miles?|shuttles?|laps?)\b/i.test(
        titleAndMain,
      )
    )
      return [];
    return [
      {
        source,
        patterns: Object.entries(patternRules)
          .filter(([, pattern]) => pattern.test(main))
          .map(([name]) => name),
        moseyMentioned: /\bmosey\w*\b/i.test(main),
      },
    ];
  });
  eligible.sort(
    (a, b) =>
      Number(a.moseyMentioned) - Number(b.moseyMentioned) ||
      (b.source.eventDate ?? "").localeCompare(a.source.eventDate ?? ""),
  );
  const byAO = new Map<string, typeof eligible>();
  const seenMain = new Set<string>();
  for (const item of eligible) {
    const key = normalized(workoutText(item.source, true));
    if (seenMain.has(key)) continue;
    seenMain.add(key);
    const ao = item.source.ao ?? "";
    const group = byAO.get(ao) ?? [];
    group.push(item);
    byAO.set(ao, group);
  }
  const selected: typeof eligible = [];
  for (
    let index = 0;
    selected.length < 25 && index < eligible.length;
    index++
  ) {
    for (const group of byAO.values()) {
      if (group[index]) selected.push(group[index]);
      if (selected.length === 25) break;
    }
  }
  const breakdown = Object.fromEntries(
    Object.keys(patternRules).map((name) => [
      name,
      selected.filter((item) => item.patterns.includes(name)).length,
    ]),
  );
  await writeFile(
    resolve(target, "shortlist.json"),
    JSON.stringify(selected, null, 2),
    { mode: 0o600 },
  );
  console.log(
    "FE_PRIVATE_REVIEW_SUMMARY " +
      JSON.stringify({
        eligible: seenMain.size,
        shortlisted: selected.length,
        aos: new Set(selected.map((item) => item.source.ao)).size,
        moseyMentioned: selected.filter((item) => item.moseyMentioned).length,
        patterns: breakdown,
      }),
  );
}

const fetchBootcamp: typeof fetch = async (input, init) => {
  await sleep(500);
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(input, {
      ...init,
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 429 || attempt === 2) return response;

    const retryAfter = response.headers.get("retry-after")?.trim();
    const advisedDelay = retryAfter
      ? /^\d+$/.test(retryAfter)
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now()
      : NaN;
    const delay = Math.max(
      1000,
      Number.isFinite(advisedDelay) ? advisedDelay : 15000 * (attempt + 1),
    );
    if (delay > 60000) return response;
    await response.body?.cancel();
    console.log(
      "FE_PRIVATE_REVIEW_RATE_LIMIT retrying after " +
        Math.ceil(delay / 1000) +
        " seconds",
    );
    await sleep(delay);
  }
};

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
    startDate: new Date(Date.now() - (bootcampOnly ? 365 : 120) * 86400000)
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
      rows.push(
        ...(await fetchNation({
          ...options,
          aoId: ao.nationOrgId,
          fetcher: fetchBootcamp,
        })),
      );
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
  if (bootcampOnly) await writeBootcampShortlist(target, candidates);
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
