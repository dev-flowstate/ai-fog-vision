import { expect, test, type Page } from "@playwright/test";
import { shot, trackErrors } from "./helpers";

const received = async (page: Page) => {
  const text = (await page.getByTestId("tele-sent-recv").textContent()) ?? "";
  return Number(text.split("/")[1]?.trim() || 0);
};

test("live camera: activate, stream, capture, pause, switch, record", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/live");
  await page.getByRole("button", { name: "Activate camera" }).click();
  await expect(page.getByRole("button", { name: "Stop camera" })).toBeVisible();

  // Real inference results stream back.
  await expect.poll(() => received(page), { timeout: 60_000 }).toBeGreaterThan(5);
  await expect(page.getByTestId("tele-link")).toHaveText("Live");
  await expect(page.getByTestId("tele-end-to-end")).toHaveText(/\d+ ms/);
  await expect(page.getByTestId("tele-proc-fps")).not.toHaveText("—");
  await expect(page.getByRole("region", { name: "visibility.json" })).toContainText(/fog|clear/i);

  // The enhanced canvas holds real pixels.
  const lit = await page.locator('canvas[aria-label="Enhanced camera feed"]').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 400) sum += d[i];
    return { w: c.width, mean: sum / (d.length / 400) };
  });
  expect(lit.w).toBeGreaterThan(0);
  expect(lit.mean).toBeGreaterThan(5);
  await page.screenshot({ path: shot("flow-live-camera"), fullPage: true });
  await page.waitForTimeout(5000); // let the rate settle, then record the measured telemetry
  const tele: Record<string, string | null> = {};
  for (const k of ["proc-fps", "end-to-end", "server", "network", "dropped", "frame"]) tele[k] = await page.getByTestId(`tele-${k}`).textContent();
  console.log("LIVE TELEMETRY", JSON.stringify(tele));

  await page.getByRole("button", { name: "Capture" }).click();
  await expect(page.getByText(/Frame captured/)).toBeVisible();

  await page.getByRole("button", { name: "Pause processing" }).click();
  await expect(page.getByText("PAUSED — NOT LIVE")).toBeVisible();
  await page.getByRole("button", { name: "Resume processing" }).click();
  await expect(page.getByText("PAUSED — NOT LIVE")).toBeHidden();

  await page.getByRole("button", { name: "Switch" }).click();
  await expect(page.getByRole("button", { name: "Stop camera" })).toBeVisible();
  const before = await received(page);
  await expect.poll(() => received(page), { timeout: 30_000 }).toBeGreaterThan(before);

  await page.getByRole("button", { name: "Record" }).click();
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: /^Stop \d/ }).click();
  await expect(page.getByText("Recording saved in this browser")).toBeVisible();
  await page.getByRole("link", { name: "Process in Video Analysis" }).click();
  await expect(page).toHaveURL(/\/video\?recording=/);
  await expect(page.getByText(/recording-.*\.(webm|mp4)/)).toBeVisible();

  await page.goto("/image");
  await expect(page.getByRole("region", { name: "camera_captures" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("stale results are flagged and never presented as live", async ({ page }) => {
  // Delay every server message by 2.5 s, longer than the 1.5 s stale threshold.
  await page.routeWebSocket(/\/ws\/live$/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => setTimeout(() => ws.send(msg), 2500));
  });
  await page.goto("/live");
  await page.getByRole("button", { name: "Activate camera" }).click();
  await expect(page.getByText("STALE — NOT LIVE")).toBeVisible({ timeout: 20_000 });
});

test("permission denied shows guidance", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await page.goto("/live");
  await page.getByRole("button", { name: "Activate camera" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Camera permission was denied" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Activate camera" })).toBeVisible();
});

test("missing camera is reported", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("none", "NotFoundError"));
  });
  await page.goto("/live");
  await page.getByRole("button", { name: "Activate camera" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "No camera was found" })).toBeVisible();
});

test("camera disconnection is detected", async ({ page }) => {
  await page.goto("/live");
  await page.getByRole("button", { name: "Activate camera" }).click();
  await expect(page.getByRole("button", { name: "Stop camera" })).toBeVisible();
  await page.locator('video[aria-label="Original camera feed"]').evaluate((v: HTMLVideoElement) => {
    (v.srcObject as MediaStream).getVideoTracks()[0].dispatchEvent(new Event("ended"));
  });
  await expect(page.getByRole("alert").filter({ hasText: "disconnected" })).toBeVisible();
});
