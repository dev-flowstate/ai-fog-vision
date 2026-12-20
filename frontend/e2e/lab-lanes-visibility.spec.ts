import { expect, test } from "@playwright/test";
import { fixture, shot, trackErrors } from "./helpers";

test("Vision Lab: synthetic dataset → automated run → report → CSV", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/lab");
  await page.getByLabel("New dataset name").fill("e2e synthetic");
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByLabel("Scenes").fill("1");
  await page.getByRole("button", { name: "Generate 5 images" }).click();
  await expect(page.getByRole("region", { name: "items" })).toContainText("synthetic_s42_00_very_dense");

  await page.getByLabel("Run label").fill("baseline");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const report = page.getByRole("region", { name: /\.report$/ });
  await expect(report).toContainText("COMPLETED", { timeout: 120_000 });
  await expect(page.getByRole("region", { name: "fog_removal.metrics" })).toContainText("PSNR gain");
  await expect(page.getByRole("region", { name: "lanes.metrics" })).toContainText("F1");
  await expect(page.getByRole("region", { name: "fog_classifier.metrics" })).toContainText("Accuracy");
  await expect(page.getByRole("region", { name: "objects.metrics" })).toContainText("Attach YOLO labels");

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "CSV" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.csv$/);
  await page.screenshot({ path: shot("flow-vision-lab"), fullPage: true });
  expect(errors).toEqual([]);
});

test("Lane assistance with an image source", async ({ page }) => {
  await page.goto("/lanes");
  await page.getByRole("radio", { name: "Image" }).click();
  await page.locator('input[type="file"]').setInputFiles(fixture("foggy.jpg"));
  await expect(page.getByRole("region", { name: "lanes.log" })).toContainText(/Tracking|Partial/, { timeout: 60_000 });
  await expect(page.getByRole("region", { name: "lanes.log" })).toContainText("Left boundary");
  await page.screenshot({ path: shot("flow-lanes-image"), fullPage: true });
});

test("Visibility monitor with an image source", async ({ page }) => {
  await page.goto("/visibility");
  await page.getByRole("radio", { name: "Image" }).click();
  await page.locator('input[type="file"]').setInputFiles(fixture("foggy.jpg"));
  await expect(page.getByText("Current condition")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("region", { name: "signals.raw" })).toContainText("Haze density");
  await page.screenshot({ path: shot("flow-visibility-image"), fullPage: true });
});
