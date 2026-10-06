import { describe, expect, it } from "vitest";

import {
  advanceHomeFlowHistory,
  findNextPageIndex,
  findPreviousPageIndex,
  homePageForContext,
} from "./app-navigation";
import type { NavigationState, PageContext } from "./app-types";

const connectedContext: PageContext = {
  hasAccountContext: true,
  workspace: { id: "workspace" } as PageContext["workspace"],
  filespace: { id: "filespace" } as PageContext["filespace"],
  isMounted: true,
};

describe("app navigation", () => {
  it("advances home-flow history when setup state changes", () => {
    expect(advanceHomeFlowHistory({ entries: ["setup-dashboard"], index: 0 }, "mounted")).toEqual({
      entries: ["setup-dashboard", "mounted"],
      index: 1,
    });
  });

  it.each(["settings", "spaces"] as const)("does not replace %s during home-flow changes", (page) => {
    const history: NavigationState = { entries: ["setup-dashboard", page], index: 1 };
    expect(advanceHomeFlowHistory(history, "mounted")).toBe(history);
  });

  it("does not auto-advance while the user is browsing back in history", () => {
    const history: NavigationState = { entries: ["setup-dashboard", "settings"], index: 0 };
    expect(advanceHomeFlowHistory(history, "mounted")).toBe(history);
  });

  it("skips unavailable pages for back and forward navigation", () => {
    const entries = ["mounted", "setup-dashboard", "settings"] as const;
    expect(findPreviousPageIndex([...entries], 2, connectedContext)).toBe(0);
    expect(findNextPageIndex([...entries], 0, connectedContext)).toBe(2);
  });

  it("lands on the available home page as account state is removed", () => {
    expect(homePageForContext({ ...connectedContext, filespace: undefined, isMounted: false })).toBe("setup-filespace");
    expect(homePageForContext({ ...connectedContext, workspace: undefined, filespace: undefined, isMounted: false })).toBe("setup-workspace");
    expect(homePageForContext({ ...connectedContext, hasAccountContext: false })).toBe("login");
  });
});
