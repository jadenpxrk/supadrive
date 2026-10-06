import { Button, Card, sx, Text } from "@supadrive/ui";

import {
  useEmptySpaceTrashMutation,
  useRestoreSpaceTrashItemMutation,
  useSpaceTrashQuery,
} from "../queries";
import { app } from "../styles/app.stylex";

export function SpaceTrashSection({ enabled }: { enabled: boolean }) {
  const trash = useSpaceTrashQuery(enabled);
  const restore = useRestoreSpaceTrashItemMutation();
  const emptyTrash = useEmptySpaceTrashMutation();
  const items = trash.data?.items ?? [];
  const busy = restore.isPending || emptyTrash.isPending;
  const error = restore.error ?? emptyTrash.error;

  if (!enabled || (items.length === 0 && !error)) {
    return null;
  }

  return (
    <section {...sx(app.settingsSection)}>
      <div {...sx(app.settingsIntro)}>
        <Text weight="medium">Trash</Text>
        <Text size="sm" tone="muted">
          Deleted items from this Space. Restore them, or empty the trash to remove them permanently.
        </Text>
      </div>
      <Card size="flush">
        {items.map((item, index) => (
          <article key={item.id} {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text sx={app.textTruncate} weight="medium">
                {item.name}
              </Text>
              <Text size="sm" tone="muted">
                {item.kind === "folder" ? "Folder" : "File"}
              </Text>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              loading={restore.isPending && restore.variables === item.id}
              onClick={() => void restore.mutateAsync(item.id)}
            >
              Restore
            </Button>
          </article>
        ))}
        {items.length > 0 ? (
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text size="sm" tone="muted">
                {items.length === 1 ? "1 item in the trash" : `${items.length} items in the trash`}
              </Text>
            </div>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              loading={emptyTrash.isPending}
              onClick={() => void emptyTrash.mutateAsync()}
            >
              Empty Trash
            </Button>
          </article>
        ) : null}
      </Card>
      {error ? (
        <Text size="sm" tone="danger">
          {error.message}
        </Text>
      ) : null}
    </section>
  );
}
