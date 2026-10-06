import type { AppPage, NavigationState, PageContext } from "./app-types";

const HOME_FLOW_PAGES = new Set<AppPage>([
  "login",
  "setup-workspace",
  "setup-filespace",
  "setup-dashboard",
  "mounted",
]);

export function isHomeFlowPage(page: AppPage): boolean {
  return HOME_FLOW_PAGES.has(page);
}

export function advanceHomeFlowHistory(previous: NavigationState, homePage: AppPage): NavigationState {
  if (previous.index !== previous.entries.length - 1) {
    return previous;
  }

  const head = previous.entries[previous.entries.length - 1];
  if (!isHomeFlowPage(head) || head === homePage) {
    return previous;
  }

  return {
    entries: [...previous.entries, homePage],
    index: previous.index + 1,
  };
}

export function homePageForContext(context: PageContext): AppPage {
  if (!context.hasAccountContext) {
    return "login";
  }

  if (!context.workspace) {
    return "setup-workspace";
  }

  if (!context.filespace) {
    return "setup-filespace";
  }

  if (context.isMounted) {
    return "mounted";
  }

  return "setup-dashboard";
}

export function spacesPageForContext(context: PageContext): AppPage {
  if (!context.hasAccountContext) {
    return "login";
  }

  if (!context.workspace) {
    return "setup-workspace";
  }

  return "spaces";
}

export function isPageAvailable(page: AppPage, context: PageContext): boolean {
  if (!context.hasAccountContext) {
    return page === "login";
  }

  if (page === "settings") {
    return true;
  }

  if (!context.workspace) {
    return page === "setup-workspace";
  }

  if (page === "spaces") {
    return true;
  }

  if (!context.filespace) {
    return page === "setup-filespace";
  }

  if (context.isMounted) {
    return page === "mounted";
  }

  return page === "setup-dashboard";
}

export function findPreviousPageIndex(
  entries: AppPage[],
  index: number,
  context: PageContext,
): number {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (isPageAvailable(entries[i], context)) {
      return i;
    }
  }
  return -1;
}

export function findNextPageIndex(
  entries: AppPage[],
  index: number,
  context: PageContext,
): number {
  for (let i = index + 1; i < entries.length; i += 1) {
    if (isPageAvailable(entries[i], context)) {
      return i;
    }
  }
  return -1;
}
