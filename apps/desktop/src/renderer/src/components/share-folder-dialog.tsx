import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Stack,
  Text,
  sx,
} from "@supadrive/ui";

import type { SpaceEntry, WorkspaceAccess } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import { useSetSpaceItemGrantMutation, useSpaceItemGrantsQuery, useWorkspaceDirectoryQuery } from "../queries";
import { ErrorMessage } from "./error-message";

const shareAccessItems: Record<WorkspaceAccess, string> = {
  write: "Can edit",
  read: "Can view",
  none: "No access",
};

export function ShareFolderDialog({
  entry,
  onOpenChange,
}: {
  entry: SpaceEntry | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = entry !== null;
  const directoryQuery = useWorkspaceDirectoryQuery(open);
  const grantsQuery = useSpaceItemGrantsQuery(entry?.path ?? "", open);
  const setGrant = useSetSpaceItemGrantMutation();
  const members = (directoryQuery.data?.members ?? []).filter((member) => member.role !== "owner");

  function accessFor(userID: string): WorkspaceAccess {
    return grantsQuery.data?.grants.find((grant) => grant.userID === userID)?.access ?? "none";
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share “{entry?.name}”</DialogTitle>
          <DialogDescription>
            Give members their own access to this folder. “No access” removes the folder grant and
            falls back to their Space access.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {directoryQuery.isLoading || grantsQuery.isLoading ? (
            <Text size="sm" tone="muted">Loading members…</Text>
          ) : members.length === 0 ? (
            <Text size="sm" tone="muted">Invite members to share this folder with them.</Text>
          ) : (
            <Stack gap="small">
              {members.map((member) => (
                <div key={member.userID} {...sx(app.shareRow)}>
                  <Text truncate size="sm">{member.email}</Text>
                  <Select
                    items={shareAccessItems}
                    value={accessFor(member.userID)}
                    onValueChange={(value) => {
                      if (entry && (value === "none" || value === "read" || value === "write")) {
                        void setGrant.mutateAsync({ path: entry.path, userID: member.userID, access: value });
                      }
                    }}
                  >
                    <SelectTrigger sx={app.selectWidth} size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="write">Can edit</SelectItem>
                      <SelectItem value="read">Can view</SelectItem>
                      <SelectItem value="none">No access</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </Stack>
          )}
          <ErrorMessage message={setGrant.error?.message ?? grantsQuery.error?.message} />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

