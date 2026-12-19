import { Badge, Button, Card, Stack, Text, sx } from "@supadrive/ui";
import { useState } from "react";

import type { ProductFilespace } from "../../../shared/product-types";
import { useBranchesQuery, useDeleteBranchMutation } from "../queries";
import { app } from "../styles/app.stylex";
import { ForkBranchDialog, LandBranchDialog } from "./branch-dialogs";
import { ErrorMessage } from "./error-message";

export function BranchesSettings({ filespace }: { filespace?: ProductFilespace }) {
  const filespaceID = filespace?.id ?? "";
  const branchesQuery = useBranchesQuery(filespaceID, Boolean(filespaceID));
  const deleteBranch = useDeleteBranchMutation();
  const [forkOpen, setForkOpen] = useState(false);
  const [landSource, setLandSource] = useState<string | null>(null);
  const branches = branchesQuery.data ?? [];

  if (!filespace) {
    return null;
  }

  return (
    <section {...sx(app.settingsSection)}>
      <div {...sx(app.inlineFieldRow)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Branches</Text>
          <Text size="sm" tone="muted">
            Manage copy-on-write branches for {filespace.name}.
          </Text>
        </div>
        <Button size="sm" variant="outline" onClick={() => setForkOpen(true)}>
          Fork branch
        </Button>
      </div>
      <Card size="flush">
        {branchesQuery.isLoading ? (
          <article {...sx(app.settingsRow)}>
            <Text size="sm" tone="muted">Loading branches…</Text>
          </article>
        ) : branches.length === 0 ? (
          <article {...sx(app.settingsRow)}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">No branches found</Text>
              <Text size="sm" tone="muted">
                Fork a branch to make isolated changes and land them back into main.
              </Text>
            </div>
          </article>
        ) : (
          branches.map((branch, index) => {
            const isMain = branch.id === "main";
            const deletingThis =
              deleteBranch.isPending && deleteBranch.variables?.branchID === branch.id;
            return (
              <article
                key={branch.id}
                {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}
              >
                <div {...sx(app.rowBody)}>
                  <Stack alignItems="center" direction="inline" gap="small-200">
                    <Text sx={app.monoText} weight="medium">{branch.id}</Text>
                    {isMain ? <Badge size="xs" variant="secondary">Default</Badge> : null}
                  </Stack>
                  <Text size="sm" tone="muted">
                    {branch.parentBranchID
                      ? `From ${branch.parentBranchID} · base rev ${branch.baseRevision} · head rev ${branch.headRevision}`
                      : `Head rev ${branch.headRevision}`}
                  </Text>
                </div>
                {!isMain ? (
                  <Stack alignItems="center" direction="inline" gap="small-200">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={deleteBranch.isPending}
                      onClick={() => setLandSource(branch.id)}
                    >
                      Land
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={deleteBranch.isPending}
                      loading={deletingThis}
                      onClick={() => void deleteBranch.mutateAsync({ filespaceID, branchID: branch.id })}
                    >
                      Delete
                    </Button>
                  </Stack>
                ) : null}
              </article>
            );
          })
        )}
      </Card>
      <ErrorMessage message={deleteBranch.error?.message ?? branchesQuery.error?.message} />
      <ForkBranchDialog
        open={forkOpen}
        onOpenChange={setForkOpen}
        filespaceID={filespaceID}
        branches={branches}
        defaultFromBranch="main"
      />
      <LandBranchDialog
        open={landSource !== null}
        onOpenChange={(open) => {
          if (!open) {
            setLandSource(null);
          }
        }}
        filespaceID={filespaceID}
        sourceBranchID={landSource ?? ""}
        branches={branches}
      />
    </section>
  );
}
