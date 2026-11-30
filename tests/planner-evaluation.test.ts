import { expect, it, vi } from "vitest";
import {
  assessEvaluation,
  evaluationCases,
  runEvaluation,
} from "../server/planner-evaluation";
import { fallbackPlan } from "../src/fallback";
import { plannerRequestSchema } from "../src/planner-contract";
it("never reports a template fallback as a successful live AI evaluation", () => {
  const request = plannerRequestSchema.parse(evaluationCases[0].request);
  expect(assessEvaluation(fallbackPlan(request), request).outcome).toBe(
    "template",
  );
  expect(() =>
    assessEvaluation({ provider: "Gemini", plan: {} }, request),
  ).toThrow();
});
it("stops at an authentication barrier without probing other hosts or retrying providers", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response("Sign in", { status: 401 }));
  const report = await runEvaluation(
    "https://studio-ux-streamline--fe-workout-planner.netlify.app",
    fetcher,
  );
  expect(report.passed).toBe(false);
  expect(report.results[0].outcome).toBe("auth-blocked");
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(runEvaluation("https://q.f3thefe.com", fetcher)).rejects.toThrow(
    "staging",
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("evaluates refinement with a fixed draft after generation fails", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (_url, options) => {
      const request = plannerRequestSchema.parse(
        JSON.parse(String(options?.body)),
      );
      if (!request.current) return new Response(null, { status: 503 });
      const response = fallbackPlan(request);
      const revised = {
        ...response,
        provider: "Gemini",
        model: "fixture",
        plan: { ...response.plan, title: request.current.title },
      };
      return Response.json(revised);
    });
  const report = await runEvaluation(
    "https://studio-ux-streamline--fe-workout-planner.netlify.app",
    fetcher,
  );

  expect(fetcher).toHaveBeenCalledTimes(4);
  const request = plannerRequestSchema.parse(
    JSON.parse(String(fetcher.mock.calls[3][1]?.body)),
  );
  expect(request.current?.title).toBe("Digging for Gold");
  expect(request.current?.equipment).toContain("Coupon");
  expect(request.current?.running).toBe("Light");
  expect(request.planning?.pax).toBe(13);
  expect(request.site?.overrides.track).toBe("unavailable");
  expect(report.results.map((result) => result.outcome)).toEqual([
    "request-failed",
    "request-failed",
    "request-failed",
    "ai",
  ]);
  expect(report.passed).toBe(false);
});
