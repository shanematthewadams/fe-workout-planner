import venues from "../data/venues.json";
import type { LocalAO } from "./discovery";
import { aoProfiles } from "./discovery.ts";
import { mentionedMovements } from "./movements";
import { aoKey } from "./model";
import {
  FEATURES,
  amenitiesSchema,
  AMENITY_FEATURES,
  SURFACES,
  LIGHTING,
  type Feature,
  type Availability,
  type SiteInput,
} from "./site-contract";
export function findAO(name: string, prompt = "") {
  const needle = aoKey(name || prompt);
  return aoProfiles.find((a) =>
    name ? aoKey(a.name) === needle : needle.includes(aoKey(a.name)),
  );
}
/** Trusted regional baseline, supplied by server code after catalog validation, never request JSON. */
export type SiteBaseline = {
  features: LocalAO["features"];
  amenities: LocalAO["amenities"];
  venue?: string;
  venueId?: string;
  venueRequired: boolean;
  flagLocation?: string;
  accessNotes: string;
  landmarks: NonNullable<LocalAO["landmarks"]>;
  sourceUrl?: string;
  capturedAt?: string;
  conventions?: { activity: "bootcamp" | "run" | "ruck"; planningMode: string };
};
export function siteContext(
  aoName: string,
  prompt = "",
  site?: SiteInput,
  catalog?: SiteBaseline,
) {
  const ao = findAO(aoName, prompt);
  const seasonal = (ao?.local.venues?.length ?? 0) > 1;
  const venueRequired = catalog
    ? catalog.venueRequired
    : seasonal && !ao?.local.venues?.some((v) => v.id === site?.venueId);
  const venue = ao?.local.venues?.find((value) => value.id === site?.venueId);
  const venueId = venue?.id ?? (!seasonal ? ao?.local.venueId : undefined);
  const sharedVenue = venueId
    ? (venues as Record<string, LocalAO & { name: string }>)[venueId]
    : undefined;
  const baseline = catalog
    ? catalog.features
    : {
        ...sharedVenue?.features,
        ...(seasonal ? venue?.features : ao?.local.features),
      };
  const baselineAmenities = catalog
    ? catalog.amenities
    : {
        ...sharedVenue?.amenities,
        ...(!seasonal ? ao?.local.amenities : {}),
      };
  const localDraft = venueRequired ? {} : (site?.localDraft ?? {});
  const features = Object.fromEntries(
    Object.keys(FEATURES).map((key) => [
      key,
      baseline?.[key as Feature]?.state ?? "unknown",
    ]),
  ) as Record<Feature, Availability>;
  // JSON booleans are explicit facts; missing/null stays unknown. Temporary values never publish.
  const amenities = amenitiesSchema.parse({
    ...baselineAmenities,
    ...site?.amenities,
  });
  const applyAmenities = (
    source: Partial<import("./site-contract").Amenities> | undefined,
  ) => {
    for (const [key, feature] of Object.entries(AMENITY_FEATURES)) {
      const value = source?.[key as keyof typeof AMENITY_FEATURES];
      if (value !== undefined)
        features[feature] =
          value === null ? "unknown" : value ? "available" : "unavailable";
    }
  };
  applyAmenities(baselineAmenities);
  // Unpublished device edits are Q context, not a regional publication.
  for (const [feature, value] of Object.entries(localDraft))
    if (value) features[feature as Feature] = value.state;
  applyAmenities(site?.amenities);
  const notes = site?.notes ?? "";
  if (/\bno (?:venue )?(?:amenities|facilities) (?:are|were) confirmed\b/i.test(notes)) {
    for (const feature of Object.keys(FEATURES) as Feature[]) {
      if (features[feature] === "available") features[feature] = "unknown";
    }
  }
  const terms: Record<Feature, string> = {
    track: "track",
    stairs: "(?:stairs|steps)",
    bleachers: "bleachers",
    parkingLot: "parking lot",
    shelter: "(?:shelter|pavilion|covered garage)",
    hills: "hills?",
    field: "(?:field|grass|turf)",
    pullupBars: "pull[ -]?up bars?",
    benches: "benches|bench",
    walls: "walls?",
    runningRoute: "(?:measured route|running loop|measured running route)",
  };
  const claims: Partial<Record<Feature, Availability>> = {};
  const closures = new Set<Feature>();
  const clauses = (notes + "\n" + prompt).split(/[,!.;\n]|\bbut\b/i);
  for (const clause of clauses) {
    const uncertain =
      /\?|\b(?:if|maybe|might|could|possibly|assume|hopefully|whether|unless|would)\b/i.test(
        clause,
      );
    for (const feature of Object.keys(terms) as Feature[]) {
      const noun = "\\b(?:" + terms[feature] + ")\\b";
      const present = new RegExp(noun, "i").test(clause);
      if (!present) continue;
      const negative =
        /\b(?:no|not|don.t|avoid|skip|without|closed|unavailable|off limits|muddy|flooded|icy)\b/i.test(
          clause,
        );
      if (
        negative &&
        !uncertain &&
        new RegExp(
          noun +
            "[^,]{0,35}\\b(?:closed|unavailable|not available|off limits|muddy|flooded|icy)\\b|\\b(?:no|avoid|skip|without)\\s+(?:access\\s+to\\s+)?(?:the\\s+)?(?:stadium\\s+)?" +
            noun +
            "|\\b(?:do not|don.t)\\s+(?:use|have)\\s+(?:the\\s+)?" +
            noun,
          "i",
        ).test(clause)
      ) {
        claims[feature] = "unavailable";
        closures.add(feature);
      } else if (
        !negative &&
        !uncertain &&
        (new RegExp(
          noun + "\\s+(?:(?:is|are)\\s+)?(?:available|open|accessible)\\b",
          "i",
        ).test(clause) ||
          new RegExp(
            "\\b(?:we|i)\\s+(?:have(?:\\s+access\\s+to)?|can\\s+use)\\s+(?:[a-z0-9-]+\\s+){0,3}" +
              noun,
            "i",
          ).test(clause))
      )
        claims[feature] = "available";
    }
  }
  for (const feature of closures) claims[feature] = "unavailable";
  // A Q statement is temporary task context, never a regional publication.
  for (const [key, value] of Object.entries(claims))
    if (value) features[key as Feature] = value;
  for (const [key, value] of Object.entries(site?.overrides ?? {}))
    if (value) features[key as Feature] = value;
  // A closure stated in text always wins over availability for this request.
  for (const [key, value] of Object.entries(claims))
    if (value === "unavailable") features[key as Feature] = value;
  // Keep the JSON amenities and the guarded feature map consistent after closures/overrides.
  for (const [key, feature] of Object.entries(AMENITY_FEATURES)) {
    amenities[key as keyof typeof AMENITY_FEATURES] =
      features[feature] === "unknown"
        ? null
        : features[feature] === "available";
  }
  return {
    amenities,
    ao: ao?.name ?? aoName,
    features,
    available: (Object.keys(FEATURES) as Feature[]).filter(
      (f) => features[f] === "available",
    ),
    unavailable: (Object.keys(FEATURES) as Feature[]).filter(
      (f) => features[f] === "unavailable",
    ),
    unknown: (Object.keys(FEATURES) as Feature[]).filter(
      (f) => features[f] === "unknown",
    ),
    details: { ...baseline, ...localDraft },
    localDraft,
    dataSource: catalog ? ("database" as const) : ("json" as const),
    conventions: catalog?.conventions,
    venue: catalog ? catalog.venue : (venue?.name ?? sharedVenue?.name),
    venueId: catalog ? catalog.venueId : venueId,
    venueReview: catalog
      ? "Reported catalog facts; confirm current access."
      : sharedVenue?.reviewBasis,
    flagLocation: catalog ? catalog.flagLocation : ao?.local.flagLocation,
    venueRequired,
    accessNotes: catalog
      ? catalog.accessNotes
      : [ao?.local.accessNotes, venue?.access].filter(Boolean).join(" "),
    landmarks: catalog
      ? catalog.landmarks
      : (ao?.local.landmarks ?? []).filter(
          (value) => value.status === "confirmed" && value.use === "workout",
        ),
    sourceUrl: catalog
      ? catalog.sourceUrl
      : (sharedVenue?.sourceUrl ?? ao?.local.sourceUrl),
    reviewedAt: catalog
      ? catalog.capturedAt
      : (sharedVenue?.checkedAt ?? ao?.local.checkedAt),
    todayNotes: notes,
    temporaryOverrides: site?.overrides ?? {},
    qStatements: claims,
  };
}
/** Inspect physical instructions too; an empty AI dependency list cannot bypass the rule. */
export function detectFeatures(plan: {
  sections: {
    blocks: {
      instructions: string;
      exercises: { name: string; instructions: string }[];
    }[];
  }[];
}): Feature[] {
  const text = plan.sections
    .flatMap((s) =>
      s.blocks.flatMap((b) => [
        b.instructions,
        ...b.exercises.map((e) => e.name + " " + e.instructions),
      ]),
    )
    .join("\n")
    .replace(/\b(?:keep|keeping)\s+track\s+of\b/gi, "record")
    .replace(
      /\btrack\s+(?:the\s+)?(?:reps|rounds|counts|time|progress)\b/gi,
      "record counts",
    )
    .replace(/\bwall[ -]clock\b/gi, "clock");
  const patterns: Partial<Record<Feature, RegExp>> = {
    track: /\btrack\b|\b400[ -]?(?:m|meter|metre)\s+(?:oval|lap)/i,
    stairs: /\bstairs?\b|\bstaircase\b|\bstep[ -]?ups?\b/i,
    bleachers: /\bbleachers?\b/i,
    parkingLot: /\bparking\s+lot\b|\bcar\s+park\b/i,
    shelter: /\bshelter\b|\bpavilion\b|\bcovered\s+(?:garage|space|area)/i,
    hills: /\bhills?\b|\bincline\s+(?:run|sprint|repeat)/i,
    field: /\bgrass\b|\bturf\b|\bfield\b/i,
    pullupBars: /\bpull[ -]?ups?\b|\bchin[ -]?ups?\b|\bmonkey\s+bars?\b/i,
    benches:
      /\bbench(?:es)?\b|\bderkins?\b|\bdecline\s+(?:merkins?|push[ -]?ups?)\b|\bfeet\s+(?:elevated|on\s+a\s+raised)/i,
    walls: /\bwall\b|\bballs\s+to\s+the\s+wall\b/i,
    runningRoute:
      /\b(?:measured|marked|known)\s+(?:running\s+)?(?:loop|route)\b|\b(?:lake|trail)\s+(?:loop|route)/i,
  };
  return [
    ...new Set([
      ...(Object.keys(patterns) as Feature[]).filter((f) =>
        patterns[f]!.test(text),
      ),
      ...mentionedMovements(text).flatMap((m) => m.features),
    ]),
  ];
}
export function blockedFeatures(
  plan: Parameters<typeof detectFeatures>[0] & { requiredFeatures?: Feature[] },
  context: ReturnType<typeof siteContext>,
) {
  return [
    ...new Set([...(plan.requiredFeatures ?? []), ...detectFeatures(plan)]),
  ].filter((f) => context.features[f] !== "available");
}
export function describeSite(context: ReturnType<typeof siteContext>) {
  return [
    `AO: ${context.ao || "Not specified"}`,
    context.venue
      ? `Active venue: ${context.venue}`
      : context.venueRequired
        ? "Seasonal venue is unconfirmed. No venue amenities may be assumed."
        : "",
    context.flagLocation ? `Meeting point: ${context.flagLocation}` : "",
    context.accessNotes ? `Access: ${context.accessNotes}` : "",
    context.landmarks.length
      ? `Reported workout landmarks (confirm access): ${context.landmarks.map((value) => value.name + ": " + value.description + " " + value.restrictions).join("; ")}`
      : "",
    `Available: ${context.available.map((f) => FEATURES[f]).join(", ") || "no fixed features confirmed"}`,
    context.unavailable.length
      ? `Unavailable: ${context.unavailable.map((f) => FEATURES[f]).join(", ")}`
      : "",
    context.sourceUrl
      ? `Source: ${context.sourceUrl} (reviewed ${context.reviewedAt})`
      : "No regional terrain source matched.",
    Object.keys(context.qStatements).length
      ? `Q statements: ${Object.entries(context.qStatements)
          .map(([key, state]) => FEATURES[key as Feature] + " " + state)
          .join(", ")}`
      : "",
    `Coupons stored on site: ${context.amenities.couponsOnSite === null ? "unknown; bring your own if needed" : context.amenities.couponsOnSite ? "yes; Q checks access and supply" : "no; bring your own if needed"}`,
    `Surface: ${SURFACES[context.amenities.surface]}. Lighting: ${LIGHTING[context.amenities.lighting]}.`,
    Object.keys(context.localDraft).length
      ? `Unpublished device edits (Q supplied, not regionally verified): ${Object.entries(
          context.localDraft,
        )
          .map(
            ([key, value]) =>
              `${FEATURES[key as Feature]} ${value?.state}${value?.detail ? ": " + value.detail : ""}`,
          )
          .join("; ")}`
      : "",
    context.todayNotes ? `For this Q: ${context.todayNotes}` : "",
    "Unlisted features remain unknown.",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1600);
}
