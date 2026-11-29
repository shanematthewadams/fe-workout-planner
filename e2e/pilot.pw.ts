import { navigate, openOtherWays, saveWorkout, startPlanning } from "./navigation";
import { test, expect } from "@playwright/test";

test("Surprise Me builds and saves with no AI request", async ({ page }) => {
  let providerCalls = 0;
  await page.route("**/api/plan-workout", async (route) => {
    providerCalls++;
    await route.abort();
  });
  await page.goto("/");
  await startPlanning(page);
  await page
    .getByLabel("Describe your Q", { exact: true })
    .fill("Coupons today. No running. No Mary. The track is closed.");
  await page.getByRole("button", { name: "Surprise Me!", exact: true }).click();
  await saveWorkout(page);
  expect(providerCalls).toBe(0);
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem("fe-planner:v1")!).workouts[0],
  );
  expect(saved.running).toBe("None");
  expect(saved.equipment).toEqual(["Coupon"]);
  expect(
    saved.sections.map((section: { kind: string }) => section.kind),
  ).toEqual(["warmup", "thang"]);
  await page
    .getByRole("button", { name: "Print workout", exact: true })
    .click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: saved.title, exact: true }),
  ).toBeVisible();
});

test("Formal Builder creates, edits and leads a saved Dora without AI", async ({
  page,
}) => {
  let providerCalls = 0;
  await page.route("**/api/plan-workout", async (route) => {
    providerCalls++;
    await route.abort();
  });
  await page.goto("/");
  await openOtherWays(page);
  await page.getByRole("button", { name: "Formal Builder", exact: true }).click();
  await page.getByLabel("Plan title", { exact: true }).fill("Odd PAX Dora");
  await page.getByLabel("F3 style", { exact: true }).selectOption("Dora 1-2-3");
  await page.getByLabel("Coupon", { exact: true }).check();
  await page.locator(".workout-details > summary").click();
  await page.getByLabel("PAX count", { exact: true }).fill("11");
  await page.getByLabel("Work together", { exact: true }).selectOption("Partners");
  await page.getByLabel("How much running", { exact: true }).selectOption("None");
  await page.getByText("Session preferences", { exact: false }).click();
  await page.getByLabel("Include closing Mary", { exact: true }).uncheck();
  await page.getByRole("button", { name: "Build my workout", exact: true }).click();
  await saveWorkout(page);

  const draft = page.getByLabel("Generated workout draft", { exact: true });
  await expect(draft).toContainText("rotate the exercise, recovery and counting roles");
  await draft.getByRole("button", { name: "Edit Coupon chest press", exact: true }).click();
  await draft.getByLabel("Reps or duration", { exact: true }).fill("90 team total");
  await expect(draft).toContainText("90 team total");
  await navigate(page, "My Workouts");
  await page.reload();
  await page.getByRole("button", { name: "Odd PAX Dora", exact: true }).click();
  await expect(page.getByRole("main")).toContainText("90 team total");
  await page.getByRole("button", { name: /^Lead (?:this )?workout$/ }).click();
  await expect(page.getByLabel("Workout to lead", { exact: true })).toBeVisible();
  expect(providerCalls).toBe(0);

  const saved = await page.evaluate(() => {
    const { workouts } = JSON.parse(localStorage.getItem("fe-planner:v1")!);
    return workouts.find((workout: { title: string }) => workout.title === "Odd PAX Dora");
  });
  expect(saved.running).toBe("None");
  expect(saved.equipment).toEqual(["Coupon"]);
  expect(saved.schedule.requiredFeatures).toEqual([]);
  expect(saved.sections.map((section: { kind: string }) => section.kind)).toEqual(["warmup", "thang"]);
  expect(saved.sections[1].blocks[0].minutes).toBe(35);
});
