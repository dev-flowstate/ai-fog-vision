import path from "node:path";
import type { Page } from "@playwright/test";

export const fixture = (name: string) => path.join(__dirname, ".fixtures", name);
export const shot = (name: string) => path.join(__dirname, ".screens", `${name}.png`);

/** Collect console errors and uncaught exceptions raised by the app. */
export function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

export const ROUTES = ["/", "/live", "/image", "/video", "/lanes", "/visibility", "/lab", "/history", "/settings"];
export const routeName = (r: string) => (r === "/" ? "overview" : r.slice(1));
