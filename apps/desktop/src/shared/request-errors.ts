export function requestErrorKind(error: unknown): "session" | "connection" | "other" {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/(?:Supadrive|Supadrive) account request failed \(401\)|session (?:has )?expired/i.test(message)) {
    return "session";
  }
  if (/(?:Supadrive|Supadrive) API is unavailable|fetch failed|Failed to fetch|NetworkError|timed out|aborted due to timeout|(?:Supadrive|Supadrive) account request failed \((?:408|429|5\d\d)\)/i.test(message)) {
    return "connection";
  }
  return "other";
}

export function retryRequest(failureCount: number, error: unknown): boolean {
  const kind = requestErrorKind(error);
  return kind === "connection" || (kind === "other" && failureCount < 1);
}
