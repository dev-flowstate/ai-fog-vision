import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export default function globalSetup() {
  const dir = path.join(__dirname, ".fixtures");
  if (existsSync(path.join(dir, "camera.y4m")) && existsSync(path.join(dir, "road.mp4"))) return;
  const python =
    process.env.E2E_PYTHON || path.resolve(__dirname, "..", "..", "backend", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  const res = spawnSync(python, [path.join(__dirname, "make_fixtures.py"), dir], { stdio: "inherit" });
  if (res.status !== 0) throw new Error("Could not generate e2e fixtures");
}
