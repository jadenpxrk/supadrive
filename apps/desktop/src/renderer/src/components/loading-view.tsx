import {
  Button,
  Spinner,
  Text,
  sx,
} from "@supadrive/ui";
import { IconAlertCircle as AlertCircle } from "@tabler/icons-react";
import { useState } from "react";

import { requestErrorKind } from "../../../shared/request-errors";
import { app } from "../styles/app.stylex";

export function LoadingView() {
  return (
    <div {...sx(app.centerFill)}>
      <Spinner />
    </div>
  );
}

export function AppErrorView({ error, online, hasLoadedData, onRetry, onSignIn }: {
  error: Error | null;
  online: boolean;
  hasLoadedData: boolean;
  onRetry: () => Promise<unknown>;
  onSignIn: () => Promise<unknown>;
}) {
  const [retrying, setRetrying] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const kind = requestErrorKind(error);
  const sessionExpired = kind === "session";
  const serverUnavailable = /(?:health check returned |request failed \()5\d\d/.test(error?.message ?? "");
  const title = sessionExpired ? "Your session expired"
    : !online ? "You're offline"
    : serverUnavailable ? "Supadrive is temporarily unavailable"
    : kind === "connection" ? "Can't reach Supadrive"
    : "Could not load Supadrive";

  return (
    <div {...sx(app.permissionToast)} role="alert">
      <div {...sx(app.permissionToastIcon)} aria-hidden="true">
        <AlertCircle size={16} stroke={1.5} />
      </div>
      <div {...sx(app.permissionToastCopy)}>
        <Text size="sm">{title}</Text>
        <Text size="sm" tone="muted">
          {sessionExpired ? "Sign in again to reconnect."
            : !online ? "We'll reconnect when your internet is back."
            : kind === "connection" ? "We'll keep trying to reconnect."
            : "Try again in a moment."}
        </Text>
        {hasLoadedData ? <Text size="sm" tone="muted">Previously loaded information may be out of date.</Text> : null}
        {error ? (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              void navigator.clipboard.writeText(error.message).then(
                () => setCopyStatus("copied"),
                () => setCopyStatus("failed"),
              );
            }}
          >
            {copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed. Try again" : "Copy error"}
          </Button>
        ) : null}
        {actionFailed ? <Text size="sm" tone="danger">Could not complete that action. Try again.</Text> : null}
      </div>
      <Button
        size="sm"
        variant="outline"
        disabled={retrying || (!online && !sessionExpired)}
        onClick={async () => {
          setRetrying(true);
          setActionFailed(false);
          try {
            await (sessionExpired ? onSignIn() : onRetry());
          } catch {
            setActionFailed(true);
          } finally {
            setRetrying(false);
          }
        }}
      >
        {retrying ? "Please wait…" : sessionExpired ? "Sign in" : "Try again"}
      </Button>
    </div>
  );
}
