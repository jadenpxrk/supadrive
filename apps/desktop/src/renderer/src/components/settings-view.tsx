import {
  Avatar,
  AvatarFallback,
  Button,
  Card,
  Stack,
  Text,
  sx,
} from "@supadrive/ui";
import { IconChevronRight as ChevronRight } from "@tabler/icons-react";
import { useState } from "react";

import type { ProductFilespace, ProductWorkspace } from "../../../shared/product-types";
import type { ProductResources, SettingsSection } from "../app-types";
import { settingsNavigation } from "../app-types";
import { accountDisplayName, accountInitials, folderStateLabel } from "../app-display";
import { app } from "../styles/app.stylex";
import { AccessKeysSettings } from "./access-keys-settings";
import { BranchesSettings } from "./branches-settings";
import { EncryptionSettings } from "./encryption-settings";
import { KeyboardShortcutsSettings } from "./keyboard-shortcuts-settings";
import { MembersSettings } from "./members-settings";
import { PlanSettings } from "./plan-settings";
import { PreferencesSettings } from "./preferences-settings";
import { StorageSettings } from "./storage-settings";
import { SpaceTrashSection } from "./trash-settings";
import { DeleteSpaceDialog } from "./delete-space-dialog";
import { ErrorMessage } from "./error-message";
import {
  useCancelFilespaceDeletionMutation,
  useDeleteFilespaceMutation,
  useDisconnectFolderMutation,
  usePrepareFolderMutation,
  useSignOutMutation,
} from "../queries";

export function SettingsView({
  resources,
  workspace,
  section,
  onSectionChange,
}: {
  resources: ProductResources;
  workspace?: ProductWorkspace;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
}) {
  const signOut = useSignOutMutation();
  const prepareFolder = usePrepareFolderMutation();
  const disconnectFolder = useDisconnectFolderMutation();
  const deleteFilespace = useDeleteFilespaceMutation();
  const cancelDeletion = useCancelFilespaceDeletionMutation();
  const [spaceToDelete, setSpaceToDelete] = useState<ProductFilespace | null>(null);
  const email = resources.session.account?.email ?? "Signed in";
  const displayName = accountDisplayName(email);
  const pendingCount = resources.uploadStatus.pendingCount;
  const spaces = resources.filespaces
    .slice()
    .sort((left, right) => left.name.localeCompare(right.name));
  const currentSpace = spaces.find((space) => space.id === resources.currentFilespaceID) ?? spaces[0];

  if (section === "overview") {
    return (
      <div {...sx(app.settingsPage)}>
        <section {...sx(app.settingsSection)}>
          <div {...sx(app.settingsIntro)}>
            <Text weight="medium">{displayName}</Text>
            <Text size="sm" tone="muted">
              Your Supadrive preferences and settings on this Mac.
            </Text>
          </div>
          <Card size="flush">
            {settingsNavigation.map((item, index) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  {...sx([app.settingsNav, index > 0 && app.settingsRowBorder])}
                  onClick={() => onSectionChange(item.id)}
                >
                  <Icon {...sx(app.iconMuted)} />
                  <Text as="span" sx={app.textGrow} weight="medium">
                    {item.label}
                  </Text>
                  <ChevronRight {...sx(app.iconMuted)} />
                </button>
              );
            })}
          </Card>
        </section>
      </div>
    );
  }

  if (section === "account") {
    return (
      <div {...sx(app.settingsPage)}>
        <section {...sx(app.settingsSection)}>
          <div {...sx(app.settingsIntro)}>
            <Text weight="medium">Account</Text>
            <Text size="sm" tone="muted">
              Your Supadrive sign-in on this Mac.
            </Text>
          </div>
          <Card size="flush">
            <article {...sx(app.settingsRow)}>
              <Avatar size="lg">
                <AvatarFallback>{accountInitials(email)}</AvatarFallback>
              </Avatar>
              <div {...sx(app.rowBody)}>
                <Text truncate weight="medium">{email}</Text>
                <Text size="sm" tone="muted">
                  {resources.session.signedIn ? "Signed in" : "Not signed in"}
                </Text>
              </div>
            </article>
            <SettingCardRow label="Workspace" value={workspace?.name ?? "None"} />
            <SettingCardRow
              label="Spaces"
              value={
                resources.filespaces.length === 1
                  ? "1 Space"
                  : `${resources.filespaces.length} Spaces`
              }
            />
            <div {...sx([app.settingsRow, app.settingsRowBorder])}>
              <div {...sx(app.rowBody)}>
                <Text weight="medium">Log out</Text>
                <Text size="sm" tone="muted">
                  Sign out of Supadrive on this Mac. Connected Spaces stay on disk until you reconnect.
                </Text>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void signOut.mutateAsync()}
                disabled={signOut.isPending}
                loading={signOut.isPending}
              >
                Log out
              </Button>
            </div>
          </Card>
        </section>
      </div>
    );
  }

  if (section === "preferences") {
    return (
      <PreferencesSettings
        displayName={displayName}
        email={email}
      />
    );
  }

  if (section === "keyboard") {
    return <KeyboardShortcutsSettings />;
  }

  if (section === "members") {
    return <MembersSettings />;
  }

  if (section === "plan") {
    return <PlanSettings />;
  }

  if (section === "keys") {
    return (
      <AccessKeysSettings
        currentFilespaceID={resources.currentFilespaceID}
        filespaces={spaces}
      />
    );
  }

  if (section === "storage") {
    return <StorageSettings />;
  }

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Spaces</Text>
          <Text size="sm" tone="muted">
            {workspace?.name
              ? `Spaces in ${workspace.name}. Connect any Space to Finder on this Mac.`
              : "Connect any Space to Finder on this Mac."}
          </Text>
        </div>
        <Card size="flush">
          {spaces.length === 0 ? (
            <article {...sx(app.settingsRow)}>
              <div {...sx(app.rowBody)}>
                <Text weight="medium">No Spaces yet</Text>
                <Text size="sm" tone="muted">
                  Create a Space from the sidebar, then connect it here.
                </Text>
              </div>
            </article>
          ) : (
            spaces.map((space, index) => {
              const isCurrent = space.id === resources.currentFilespaceID;
              const connected = resources.connectedFilespaceIDs.includes(space.id);
              const statusLabel = isCurrent
                ? folderStateLabel(resources.folderStatus.state)
                : connected ? "Connected" : "Not connected";
              const statusDetail = isCurrent
                ? resources.folderStatus.path || resources.folderStatus.message || undefined
                : undefined;
              const connectingThisSpace =
                prepareFolder.isPending && prepareFolder.variables?.filespaceID === space.id;
              const disconnectingThisSpace =
                disconnectFolder.isPending && disconnectFolder.variables?.filespaceID === space.id;
              const deletingThisSpace =
                deleteFilespace.isPending && deleteFilespace.variables?.filespaceID === space.id;
              return (
                <article
                  key={space.id}
                  {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}
                >
                  <div {...sx(app.rowBody)}>
                    <Text sx={app.textTruncate} weight="medium">
                      {space.name}
                    </Text>
                    <Text size="sm" sx={app.breakAll} tone="muted">
                      {space.purgeAt
                        ? `Deletes on ${new Date(space.purgeAt).toLocaleDateString()}`
                        : statusDetail ? `${statusLabel} · ${statusDetail}` : statusLabel}
                    </Text>
                  </div>
                  {connected ? (
                    <Stack alignItems="center" direction="inline" gap="small-200">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={disconnectFolder.isPending || deleteFilespace.isPending}
                        onClick={() => void window.supadrive.openFilespaceFolder(space.id)}
                      >
                        Open
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={disconnectFolder.isPending || deleteFilespace.isPending}
                        loading={disconnectingThisSpace}
                        onClick={() => void disconnectFolder.mutateAsync({ filespaceID: space.id })}
                      >
                        Disconnect
                      </Button>
                      {space.purgeAt ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={disconnectFolder.isPending || cancelDeletion.isPending}
                          loading={cancelDeletion.isPending && cancelDeletion.variables?.filespaceID === space.id}
                          onClick={() => void cancelDeletion.mutateAsync({ filespaceID: space.id })}
                        >
                          Keep Space
                        </Button>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={disconnectFolder.isPending || deleteFilespace.isPending}
                          loading={deletingThisSpace}
                          onClick={() => setSpaceToDelete(space)}
                        >
                          Delete
                        </Button>
                      )}
                    </Stack>
                  ) : (
                    <Stack alignItems="center" direction="inline" gap="small-200">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={prepareFolder.isPending || disconnectFolder.isPending || deleteFilespace.isPending}
                        loading={connectingThisSpace}
                        onClick={() => void prepareFolder.mutateAsync({ filespaceID: space.id })}
                      >
                        Connect
                      </Button>
                      {space.purgeAt ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={prepareFolder.isPending || cancelDeletion.isPending}
                          loading={cancelDeletion.isPending && cancelDeletion.variables?.filespaceID === space.id}
                          onClick={() => void cancelDeletion.mutateAsync({ filespaceID: space.id })}
                        >
                          Keep Space
                        </Button>
                      ) : (
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={prepareFolder.isPending || disconnectFolder.isPending || deleteFilespace.isPending}
                          loading={deletingThisSpace}
                          onClick={() => setSpaceToDelete(space)}
                        >
                          Delete
                        </Button>
                      )}
                    </Stack>
                  )}
                </article>
              );
            })
          )}
          {pendingCount > 0 ? (
            <SettingCardRow
              label="Transfers"
              value={
                pendingCount === 1
                  ? "1 file transferring"
                  : `${pendingCount} files transferring`
              }
            />
          ) : null}
          {resources.folderStatus.state === "needsPermission" ? (
            <div {...sx([app.settingsRow, app.settingsRowBorder])}>
              <div {...sx(app.rowBody)}>
                <Text weight="medium">Enable Supadrive Folder</Text>
                <Text size="sm" tone="muted">
                  macOS needs File System Extensions permission before Spaces can mount.
                </Text>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void window.supadrive.openFileSystemExtensions()}
              >
                Open Settings
              </Button>
            </div>
          ) : null}
        </Card>
        {cancelDeletion.error ? (
          <ErrorMessage message={cancelDeletion.error.message} />
        ) : null}
      </section>
      <EncryptionSettings filespace={currentSpace} />
      <BranchesSettings filespace={currentSpace} />
      <SpaceTrashSection enabled={Boolean(resources.currentFilespaceID)} />
      <DeleteSpaceDialog
        open={spaceToDelete !== null}
        space={spaceToDelete}
        email={email}
        loading={deleteFilespace.isPending}
        error={deleteFilespace.error?.message}
        onOpenChange={(open) => {
          if (!open) {
            setSpaceToDelete(null);
          }
        }}
        onConfirm={async (input) => {
          if (!spaceToDelete) {
            return;
          }
          await deleteFilespace.mutateAsync({
            filespaceID: spaceToDelete.id,
            confirmationPhrase: input.confirmationPhrase,
            code: input.code,
          });
          setSpaceToDelete(null);
        }}
      />
    </div>
  );
}

export function SettingCardRow({
  label,
  value,
  first = false,
}: {
  label: string;
  value: string;
  first?: boolean;
}) {
  return (
    <article {...sx([app.settingsRow, !first && app.settingsRowBorder])}>
      <div {...sx(app.rowBody)}>
        <Text weight="medium">{label}</Text>
        <Text size="sm" sx={app.breakAll} tone="muted">{value}</Text>
      </div>
    </article>
  );
}
