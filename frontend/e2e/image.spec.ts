import { expect, test } from "@playwright/test";
import { fixture, shot, trackErrors } from "./helpers";

test("image upload → enhancement → comparison → downloads", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/image");
  await page.locator('input[type="file"]').setInputFiles(fixture("foggy.jpg"));
  await expect(page.getByAltText("Selected image preview")).toBeVisible();
  await page.getByRole("button", { name: "Analyze image" }).click();

  const divider = page.getByRole("slider", { name: "Comparison divider" });
  await expect(divider).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("region", { name: "visibility.json" })).toContainText(/fog|clear/i);
  await expect(page.getByRole("region", { name: "lanes.log" })).toContainText(/Tracking|Partial/);

  // Both layers come back at identical pixel dimensions.
  const sizes = await page
    .locator('img[alt="Original"], img[alt="AI enhanced"]')
    .evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => `${i.naturalWidth}x${i.naturalHeight}`));
  expect(sizes).toEqual(["960x540", "960x540"]);

  // Slider responds to keyboard; synchronized zoom applies to both layers.
  await divider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "45");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByText("1.3×")).toBeVisible();
  const transforms = await page
    .locator('img[alt="Original"], img[alt="AI enhanced"]')
    .evaluateAll((imgs) => (imgs as HTMLImageElement[]).map((i) => i.style.transform));
  expect(transforms[0]).toBe(transforms[1]);
  expect(transforms[0]).toContain("scale(1.25)");

  for (const name of ["Enhanced PNG", "Annotated JPG", "Result JSON"]) {
    const href = await page.getByRole("link", { name }).getAttribute("href");
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-disposition"]).toContain("attachment");
  }
  await page.screenshot({ path: shot("flow-image-result"), fullPage: true });
  expect(errors).toEqual([]);
});

test("unsupported image type is rejected before upload", async ({ page }) => {
  await page.goto("/image");
  await page.locator('input[type="file"]').setInputFiles({ name: "clip.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
  await expect(page.getByRole("alert").filter({ hasText: "unsupported type" })).toBeVisible();
});

test("history records the analysis", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByRole("region", { name: "history.db" })).toContainText("foggy.jpg");
});
