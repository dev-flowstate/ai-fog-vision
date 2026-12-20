import { expect, test } from "@playwright/test";
import { ROUTES, routeName, shot, trackErrors } from "./helpers";

test.describe("every page renders without errors", () => {
  for (const route of ROUTES) {
    test(`desktop ${route}`, async ({ page }) => {
      const errors = trackErrors(page);
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByText("Backend online")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: shot(`desktop-${routeName(route)}`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }
});

test.describe("mobile layouts", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const route of ROUTES) {
    test(`mobile ${route}`, async ({ page }) => {
      const errors = trackErrors(page);
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "no horizontal scrolling").toBeLessThanOrEqual(1);
      await page.screenshot({ path: shot(`mobile-${routeName(route)}`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }

  test("mobile menu opens and navigates", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Video Analysis/ }).click();
    await expect(page).toHaveURL(/\/video$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Video analysis");
  });
});
