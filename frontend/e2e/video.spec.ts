import { expect, test } from "@playwright/test";
import { fixture, shot, trackErrors } from "./helpers";

test("video upload → live progress → synchronized playback → downloads", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/video");
  await page.locator('input[type="file"]').setInputFiles(fixture("road.mp4"));
  await page.getByRole("button", { name: "Process video" }).click();

  const job = page.getByRole("region", { name: /^job_/ });
  await expect(job).toBeVisible({ timeout: 30_000 });
  await expect(job).toContainText("Frames");

  const enhanced = page.locator('video[aria-label="Enhanced video"]');
  const original = page.locator('video[aria-label="Original video"]');
  await expect(enhanced).toBeVisible({ timeout: 150_000 });
  await expect(page.getByRole("region", { name: "summary.json" })).toContainText("preserved");
  await expect(job).toContainText("45/45");

  // Wait until both videos have enough data to play (HAVE_FUTURE_DATA), as a user would.
  await page.waitForFunction(() => {
    const v = document.querySelectorAll("video");
    return v.length === 2 && [...v].every((x) => x.readyState >= 3);
  });

  // Shared playback: play, let it run, pause, then both videos must agree.
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => enhanced.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 }).toBeGreaterThan(1);
  await page.getByRole("button", { name: "Pause" }).click();
  const [a, b] = await Promise.all([original.evaluate((v: HTMLVideoElement) => v.currentTime), enhanced.evaluate((v: HTMLVideoElement) => v.currentTime)]);
  expect(b).toBeGreaterThan(0.5);
  expect(Math.abs(a - b)).toBeLessThan(0.1);

  // Synchronized seeking and playback speed.
  await page.getByRole("slider", { name: "Seek" }).fill("2");
  const [sa, sb] = await Promise.all([original.evaluate((v: HTMLVideoElement) => v.currentTime), enhanced.evaluate((v: HTMLVideoElement) => v.currentTime)]);
  expect(Math.abs(sa - 2)).toBeLessThan(0.1);
  expect(Math.abs(sb - 2)).toBeLessThan(0.1);
  await page.getByLabel("Speed").selectOption("2");
  expect(await original.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(2);
  expect(await enhanced.evaluate((v: HTMLVideoElement) => v.playbackRate)).toBe(2);

  // Layout modes.
  await page.getByRole("radio", { name: "Original" }).click();
  await expect(enhanced).toBeHidden();
  await page.getByRole("radio", { name: "Side by side" }).click();
  await expect(enhanced).toBeVisible();

  const href = await page.getByRole("link", { name: "Enhanced MP4" }).getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("video/mp4");
  await page.screenshot({ path: shot("flow-video-result"), fullPage: true });
  expect(errors).toEqual([]);
});
