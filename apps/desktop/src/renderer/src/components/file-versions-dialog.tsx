import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Stack,
  Text,
  sx,
} from "@supadrive/ui";

import type { SpaceEntry } from "../../../shared/product-types";
import { formatBytes } from "../app-display";
import { useFileVersionsQuery, useRevertFileVersionMutation } from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

export function FileVersionsDialog({
  filespaceID,
  entry,
  branch,
  onOpenChange,
}: {
  filespaceID: string;
  entry: SpaceEntry | null;
  branch?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const open = entry !== null;
  const itemID = entry?.path ?? "";
  const versionsQuery = useFileVersionsQuery(
    { filespaceID, itemID, ...(branch ? { branch } : {}) },
    open,
  );
  const revert = useRevertFileVersionMutation();
  const versions = versionsQuery.data?.versions ?? [];
  const latestVersion = versions.reduce((max, item) => Math.max(max, item.version), 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>
            {entry
              ? branch && branch !== "main"
                ? `${entry.name} on ${branch}`
                : entry.name
              : "Inspect and restore previous versions of this file."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {versionsQuery.isLoading ? (
            <Text size="sm" tone="muted">Loading versions…</Text>
          ) : versions.length === 0 && !versionsQuery.error ? (
            <Text size="sm" tone="muted">No saved versions for this file yet.</Text>
          ) : (
            <Card size="flush">
              {versions.map((item, index) => {
                const isLatest = item.version === latestVersion;
                const revertingThis = revert.isPending && revert.variables?.version === item.version;
                return (
                  <article
                    key={item.id}
                    {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}
                  >
                    <div {...sx(app.rowBody)}>
                      <Stack alignItems="center" direction="inline" gap="small-200">
                        <Text weight="medium">v{item.version}</Text>
                        {isLatest ? <Badge size="xs" variant="secondary">Current</Badge> : null}
                      </Stack>
                      <Text size="sm" tone="muted">
                        {new Date(item.createdAt).toLocaleString()}
                        {item.sizeBytes !== undefined ? ` · ${formatBytes(item.sizeBytes)}` : ""}
                      </Text>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isLatest || revert.isPending}
                      loading={revertingThis}
                      onClick={() => {
                        if (!entry) {
                          return;
                        }
                        void revert.mutateAsync({
                          filespaceID,
                          itemID: entry.path,
                          version: item.version,
                          ...(branch ? { branch } : {}),
                        });
                      }}
                    >
                      Revert
                    </Button>
                  </article>
                );
              })}
            </Card>
          )}
          <ErrorMessage message={revert.error?.message ?? versionsQuery.error?.message} />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
