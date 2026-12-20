import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { fixture } from "./helpers";

// Measured on the local production build (no network throttling). Not a substitute for field data.
const ROUTES = ["/", "/live", "/image", "/video", "/lanes", "/visibility", "/lab", "/history", "/settings"];

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

test("web performance of the production build", async ({ browser, request }) => {
  test.setTimeout(300_000);
  const pages: Record<string, unknown> = {};
  for (const route of ROUTES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, number>;
      w.__lcp = 0;
      w.__cls = 0;
      w.__inp = 0;
      new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__lcp = e.startTime))).observe({ type: "largest-contentful-paint", buffered: true });
      new PerformanceObserver((l) =>
        l.getEntries().forEach((e) => {
          const s = e as PerformanceEntry & { value: number; hadRecentInput: boolean };
          if (!s.hadRecentInput) w.__cls += s.value;
        }),
      ).observe({ type: "layout-shift", buffered: true });
      new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__inp = Math.max(w.__inp, e.duration)))).observe({
        type: "event",
        buffered: true,
        durationThreshold: 16,
      } as PerformanceObserverInit);
    });
    await page.goto(route, { waitUntil: "networkidle" });
    // One representative interaction per page for INP.
    const target = page.locator('[role="switch"], [role="radio"]').first();
    if (await target.count()) await target.click();
    else await page.getByRole("link", { name: /Overview/ }).first().hover();
    await page.waitForTimeout(1200);
    pages[route] = await page.evaluate(() => {
      const w = window as unknown as Record<string, number>;
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      const js = performance.getEntriesByType("resource").filter((r) => r.name.endsWith(".js")) as PerformanceResourceTiming[];
      return {
        ttfb_ms: Math.round(nav.responseStart),
        dom_content_loaded_ms: Math.round(nav.domContentLoadedEventEnd),
        load_ms: Math.round(nav.loadEventEnd),
        lcp_ms: Math.round(w.__lcp),
        cls: Number(w.__cls.toFixed(4)),
        inp_ms: Math.round(w.__inp),
        js_requests: js.length,
        js_transfer_kb: Math.round(js.reduce((a, r) => a + r.transferSize, 0) / 1024),
      };
    });
    await ctx.close();
  }

  // API latency, measured from the test runner.
  const health: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await request.get("http://127.0.0.1:8100/api/health");
    health.push(performance.now() - t0);
  }
  const image: number[] = [];
  const buf = readFileSync(fixture("foggy.jpg"));
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now();
    const res = await request.post("http://127.0.0.1:8100/api/analyze/image", {
      multipart: { file: { name: "foggy.jpg", mimeType: "image/jpeg", buffer: buf }, save_history: "false" },
    });
    expect(res.status()).toBe(200);
    image.push(performance.now() - t0);
  }

  // Shipped JavaScript (all client chunks, raw and gzip).
  const chunks = walk(path.join(__dirname, "..", ".next", "static")).filter((f) => f.endsWith(".js"));
  const raw = chunks.reduce((a, f) => a + statSync(f).size, 0);
  const gz = chunks.reduce((a, f) => a + gzipSync(readFileSync(f)).length, 0);

  const report = {
    measured_at: new Date().toISOString(),
    conditions: "local production build (next start), Edge headless, 1440x900, no throttling",
    pages,
    api: {
      health_median_ms: Number(median(health).toFixed(1)),
      image_analysis_960x540_median_ms: Math.round(median(image)),
    },
    bundle: { client_js_files: chunks.length, total_raw_kb: Math.round(raw / 1024), total_gzip_kb: Math.round(gz / 1024) },
  };
  const out = path.join(__dirname, "..", "..", "docs", "benchmarks");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "web-vitals.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  for (const p of Object.values(pages) as { cls: number }[]) expect(p.cls).toBeLessThan(0.1);
});
