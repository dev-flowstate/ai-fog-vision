import path from "node:path";
import { defineConfig } from "@playwright/test";

// Isolated stack for tests: backend on :8100 with throwaway storage, production frontend build on :3100.
const FIXTURES = path.join(__dirname, "e2e", ".fixtures");
const PYTHON = process.env.E2E_PYTHON || path.resolve(__dirname, "..", "backend", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  workers: 1, // the backend is CPU-bound; serial runs keep timings meaningful
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e/.report" }]],
  globalSetup: "./e2e/global-setup.ts",
  outputDir: "e2e/.results",
  use: {
    baseURL: "http://localhost:3100",
    channel: process.env.E2E_CHANNEL || "msedge",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
    permissions: ["camera"],
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
        `--use-file-for-fake-video-capture=${path.join(FIXTURES, "camera.y4m")}`,
      ],
    },
  },
  webServer: [
    {
      command: `"${PYTHON}" -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8100`,
      cwd: path.resolve(__dirname, "..", "backend"),
      url: "http://127.0.0.1:8100/api/health",
      env: {
        STORAGE_DIR: path.join(__dirname, "e2e", ".storage"),
        FRONTEND_URL: "http://localhost:3100",
        RATE_LIMIT_PER_MINUTE: "100000",
        LIVE_MODEL_PATH: "models/yolo11n-480.onnx",
      },
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: "npm run build && npx next start -p 3100",
      url: "http://localhost:3100",
      env: { NEXT_PUBLIC_BACKEND_URL: "http://localhost:8100" },
      timeout: 400_000,
      reuseExistingServer: false,
    },
  ],
});
