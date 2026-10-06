import { Text, sx } from "@supadrive/ui";

import type { SupadriveFolderStatus, ProductFilespace } from "../../../shared/product-types";
import { folderStateLabel } from "../app-display";
import { productFolderPath } from "../../../shared/product-mappers";
import { app } from "../styles/app.stylex";

export function AppStatusBar({
  filespace,
  status,
  pendingCount,
}: {
  filespace?: ProductFilespace;
  status: SupadriveFolderStatus;
  pendingCount: number;
}) {
  return (
    <div {...sx(app.statusBar)}>
      <div {...sx(app.statusStart)}>
        <Text size="sm" sx={app.statusText} tone="muted" truncate wrap="nowrap">
          {`${filespace?.name ?? "Supadrive"} ${status.path || productFolderPath()}`}
        </Text>
        <Text size="sm" sx={app.statusFixed} tone="muted">
          {folderStateLabel(status.state)}
        </Text>
      </div>
      <Text size="sm" sx={app.statusFixed} tone="muted">
        {pendingCount > 0 ? `${pendingCount} uploading` : "Idle"}
      </Text>
    </div>
  );
}
