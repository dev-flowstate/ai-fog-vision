// Records short product clips of the running app (http://localhost:3000) for the promo ad.
const path = require("path");
const fs = require("fs");
const { chromium } = require("E:/Smog sceener/frontend/node_modules/@playwright/test");

const OUT = "E:/Smog sceener/marketing/work/clips";
const FIX = "E:/Smog sceener/frontend/e2e/.fixtures";
const BASE = "http://localhost:3000";
fs.mkdirSync(OUT, { recursive: true });

const HIDE = "nextjs-portal{display:none!important} *{scrollbar-width:none!important} ::-webkit-scrollbar{display:none}";

async function smoothScroll(page, dy, ms) {
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, dy / steps);
    await page.waitForTimeout(16);
  }
}

async function smoothMove(page, from, to, ms, down = false) {
  const steps = Math.max(2, Math.round(ms / 16));
  await page.mouse.move(from[0], from[1]);
  if (down) await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    await page.mouse.move(from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e);
    await page.waitForTimeout(16);
  }
  if (down) await page.mouse.up();
}

async function scene(browser, name, fn, camera = false) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, permissions: camera ? ["camera"] : [] });
  const page = await ctx.newPage();
  const dir = path.join(OUT, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const frames = [];
  const cdp = await ctx.newCDPSession(page);
  cdp.on("Page.screencastFrame", async (ev) => {
    const file = path.join(dir, `f${String(frames.length).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(ev.data, "base64"));
    frames.push({ file, t: (Date.now() - t0) / 1000 });
    try { await cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }); } catch {}
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  const marks = {};
  const mark = (k) => (marks[k] = (Date.now() - t0) / 1000);
  try {
    await fn(page, mark);
  } catch (e) {
    console.log(name, "ERROR", e.message);
  }
  try { await cdp.send("Page.stopScreencast"); } catch {}
  await ctx.close();
  // concat list with real per-frame durations -> constant 30 fps mp4
  const lines = [];
  for (let i = 0; i < frames.length; i++) {
    const d = i + 1 < frames.length ? frames[i + 1].t - frames[i].t : 0.5;
    lines.push(`file '${frames[i].file.replace(/\\/g, "/")}'`, `duration ${Math.max(0.001, d).toFixed(4)}`);
  }
  if (frames.length) lines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, "/")}'`);
  const list = path.join(dir, "list.txt");
  fs.writeFileSync(list, lines.join("\n"));
  const dest = path.join(OUT, `${name}.mp4`);
  const first = frames.length ? frames[0].t : 0;
  require("child_process").execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-vf", "fps=30,scale=1920:1080,format=yuv420p", "-c:v", "libx264", "-crf", "14", "-preset", "veryfast", dest]);
  for (const k of Object.keys(marks)) marks[k] = Math.max(0, marks[k] - first);
  console.log(name, frames.length, "frames", JSON.stringify(marks));
  return { name, file: dest, marks };
}

(async () => {
  const browser = await chromium.launch({
    channel: "msedge",
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${FIX}/camera.y4m`,
      "--force-device-scale-factor=1",
    ],
  });
  const results = [];

  results.push(await scene(browser, "overview", async (page, mark) => {
    await page.goto(BASE + "/", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.waitForTimeout(2500);
    const box = await page.getByRole("slider", { name: "Comparison divider" }).boundingBox();
    const y = box.y + box.height / 2;
    const frame = await page.locator('img[alt="Foggy input"]').boundingBox();
    mark("start");
    await smoothMove(page, [box.x + box.width / 2, y], [frame.x + frame.width * 0.12, y], 1500, true);
    await smoothMove(page, [frame.x + frame.width * 0.12, y], [frame.x + frame.width * 0.88, y], 2200, true);
    await smoothMove(page, [frame.x + frame.width * 0.88, y], [frame.x + frame.width * 0.5, y], 1200, true);
    await page.waitForTimeout(400);
    mark("slider_end");
    await smoothScroll(page, 700, 1800);
    await page.waitForTimeout(800);
    mark("end");
  }));

  results.push(await scene(browser, "image", async (page, mark) => {
    await page.goto(BASE + "/image", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.locator('input[type="file"]').setInputFiles(`${FIX}/foggy.jpg`);
    await page.getByRole("button", { name: "Analyze image" }).click();
    const divider = page.getByRole("slider", { name: "Comparison divider" });
    await divider.waitFor({ timeout: 60000 });
    await page.waitForTimeout(800);
    await divider.evaluate((el) => el.closest("div.border")?.scrollIntoView({ block: "start" }));
    await page.mouse.wheel(0, -90);
    await page.waitForTimeout(1200);
    const box = await divider.boundingBox();
    const y = box.y + box.height / 2;
    mark("start");
    await smoothMove(page, [box.x + box.width / 2, y], [box.x - 520, y], 1600, true);
    await smoothMove(page, [box.x - 520, y], [box.x + 380, y], 2000, true);
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(1200);
    mark("compare_end");
    await page.getByRole("button", { name: "Reset zoom" }).click();
    await smoothScroll(page, 900, 2000);
    await page.waitForTimeout(1200);
    mark("end");
  }));

  results.push(await scene(browser, "live", async (page, mark) => {
    await page.goto(BASE + "/live", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.getByRole("button", { name: "Activate camera" }).click();
    await page.getByTestId("tele-link").getByText("Live").waitFor({ timeout: 30000 });
    await page.locator('canvas[aria-label="Enhanced camera feed"]').evaluate((el) => el.parentElement.parentElement.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(2500);
    mark("start");
    await page.waitForTimeout(4500);
    mark("split_end");
    await smoothScroll(page, 600, 1500);
    await page.waitForTimeout(2500);
    mark("end");
  }, true));

  results.push(await scene(browser, "lanes", async (page, mark) => {
    await page.goto(BASE + "/lanes", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.getByRole("button", { name: "Activate camera" }).click();
    await page.getByTestId("tele-link").getByText("Live").waitFor({ timeout: 30000 });
    await page.locator('canvas[aria-label="Enhanced camera feed"]').evaluate((el) => el.parentElement.parentElement.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(2500);
    mark("start");
    await page.waitForTimeout(4500);
    mark("end");
  }, true));

  results.push(await scene(browser, "visibility", async (page, mark) => {
    await page.goto(BASE + "/visibility", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.getByRole("radio", { name: "Image" }).click();
    await page.locator('input[type="file"]').setInputFiles(`${FIX}/foggy.jpg`);
    await page.getByText("Current condition").waitFor({ timeout: 60000 });
    await page.getByText("Current condition").evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(1200);
    mark("start");
    await smoothScroll(page, 250, 2500);
    await page.waitForTimeout(1500);
    mark("end");
  }));

  results.push(await scene(browser, "lab", async (page, mark) => {
    await page.goto(BASE + "/lab", { waitUntil: "networkidle" });
    await page.addStyleTag({ content: HIDE });
    await page.getByLabel("New dataset name").fill("Synthetic fog benchmark");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByLabel("Scenes").fill("1");
    await page.getByRole("button", { name: "Generate 5 images" }).click();
    await page.getByRole("region", { name: "items" }).getByText("very_dense").first().waitFor({ timeout: 60000 });
    await page.getByLabel("Run label").fill("baseline");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const report = page.getByRole("region", { name: /\.report$/ });
    await report.getByText("COMPLETED").waitFor({ timeout: 120000 });
    await page.getByRole("region", { name: "fog_removal.metrics" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.mouse.wheel(0, -260);
    await page.waitForTimeout(1500);
    mark("start");
    await smoothScroll(page, 700, 3000);
    await page.waitForTimeout(1200);
    mark("end");
  }));

  fs.writeFileSync(path.join(OUT, "marks.json"), JSON.stringify(results, null, 2));
  await browser.close();
})();
