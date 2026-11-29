import { saveWorkout, startPlanning } from "./navigation";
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
