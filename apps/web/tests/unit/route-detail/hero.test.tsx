/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Hero } from "../../../src/features/route-detail/components/Hero";
import { routeDetailCopyFor } from "../../../src/features/route-detail/lib/copy";
import { makeRouteDetail } from "./make-route-detail";

afterEach(cleanup);

const completed = makeRouteDetail({ status: "completed", scheduledDate: "2026-07-20", checkins: ["A", "B"] });

describe("Hero", () => {
  it("always renders the route title as the page heading", () => {
    render(<Hero detail={completed} state="weekday" copy={routeDetailCopyFor("ja")} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Suga Shrine loop");
  });

  it("renders the 完走 badge with N/total in the completed state", () => {
    render(<Hero detail={completed} state="completed" copy={routeDetailCopyFor("ja")} />);
    expect(screen.getByText("完走 2/2 ✓")).toBeTruthy();
  });

  it("localizes the completed badge for en", () => {
    render(<Hero detail={completed} state="completed" copy={routeDetailCopyFor("en")} />);
    expect(screen.getByText("Complete 2/2 ✓")).toBeTruthy();
  });

  it("omits the 完走 badge outside the completed state", () => {
    render(<Hero detail={completed} state="today" copy={routeDetailCopyFor("ja")} />);
    expect(screen.queryByText(/完走/)).toBeNull();
  });
});
