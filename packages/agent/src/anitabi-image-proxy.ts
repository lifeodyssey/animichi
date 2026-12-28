import type { Point } from "@animichi/contract";
import { proxiedScreenshotUrl } from "@animichi/contract/anitabi-display";

export { proxiedScreenshotUrl };

export function proxyScreenshots(rows: Point[]): Point[] {
  return rows.map((row) => ({
    ...row, screenshot_url: proxiedScreenshotUrl(row.screenshot_url, row.id),
  }));
}
