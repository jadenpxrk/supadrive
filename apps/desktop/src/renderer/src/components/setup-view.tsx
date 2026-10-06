import { Button, Field, FieldLabel, Heading, Input, Stack, Text, sx } from "@supadrive/ui";
import type { ReactNode } from "react";
import { useState } from "react";

import type { ProductFilespace, ProductWorkspace } from "../../../shared/product-types";
import type { ProductResources } from "../app-types";
import { app } from "../styles/app.stylex";
import {
  connectFeedbackForFilespace,
  folderStatusForFilespace,
} from "../../../shared/folder-display-status";
import {
  useCreateFilespaceMutation,
  useCreateWorkspaceMutation,
  usePrepareFolderMutation,
} from "../queries";
import { SetupInvites } from "./setup-invites";
import { FilespaceDashboard } from "./filespace-dashboard";
import { ErrorMessage } from "./error-message";

export function SetupView({
  resources,
  workspace,
  filespace,
}: {
  resources: ProductResources;
  workspace?: ProductWorkspace;
  filespace?: ProductFilespace;
}) {
  const createWorkspace = useCreateWorkspaceMutation();
  const createFilespace = useCreateFilespaceMutation();
  const prepareFolder = usePrepareFolderMutation();
  const [wsName, setWsName] = useState("");
  const [fsName, setFsName] = useState("");
  const connectFeedback = connectFeedbackForFilespace({
    filespaceID: filespace?.id,
    prepareFilespaceID: prepareFolder.variables?.filespaceID,
    preparePending: prepareFolder.isPending,
    prepareError: prepareFolder.error?.message,
  });

  return (
    <>
      {!workspace ? (
        <div {...sx(app.setupWidth)}>
        <Stack gap="large-300">
        <SetupInvites />
        <SetupPanel
          title="Name your workspace"
          description="Join a workspace you were invited to, or create one to keep your Supadrive files together."
          action={
            <>
              <Field>
                <FieldLabel>Workspace name</FieldLabel>
                <Input
                  placeholder="Design Team"
                  value={wsName}
                  onChange={(event) => setWsName(event.currentTarget.value)}
                  onKeyDown={(event) => event.key === "Enter" && createWorkspace.mutateAsync({ name: wsName })}
                  autoFocus
                  size="lg"
                />
              </Field>
              <Button
                disabled={!wsName.trim() || createWorkspace.isPending}
                layout="full"
                loading={createWorkspace.isPending}
                onClick={() => void createWorkspace.mutateAsync({ name: wsName })}
                size="lg"
              >
                Continue
              </Button>
              <ErrorMessage message={createWorkspace.error?.message} />
            </>
          }
        />
        </Stack>
        </div>
      ) : !filespace ? (
        <div {...sx(app.setupWidth)}>
        <SetupPanel
          title="Name your folder"
          description="Files you add here will upload through Supadrive."
          action={
            <>
              <Field>
                <FieldLabel>Folder name</FieldLabel>
                <Input
                  placeholder="Shared media"
                  value={fsName}
                  onChange={(event) => setFsName(event.currentTarget.value)}
                  onKeyDown={(event) => event.key === "Enter" && createFilespace.mutateAsync({ workspaceID: workspace.id, name: fsName })}
                  autoFocus
                  size="lg"
                />
              </Field>
              <Button
                disabled={!fsName.trim() || createFilespace.isPending}
                layout="full"
                loading={createFilespace.isPending}
                onClick={() => void createFilespace.mutateAsync({ workspaceID: workspace.id, name: fsName })}
                size="lg"
              >
                Continue
              </Button>
              <ErrorMessage message={createFilespace.error?.message} />
            </>
          }
        />
        </div>
      ) : (
        <FilespaceDashboard
          filespace={filespace}
          status={folderStatusForFilespace({
            status: resources.folderStatus,
            filespaceID: filespace.id,
            connectedFilespaceIDs: resources.connectedFilespaceIDs,
            activePrepareFilespaceID: prepareFolder.variables?.filespaceID,
          })}
          uploads={resources.uploadStatus.files}
          connecting={connectFeedback.connecting}
          error={connectFeedback.error}
          view="gallery"
          onViewChange={() => {}}
          onConnect={() => void prepareFolder.mutateAsync({ filespaceID: filespace.id })}
        />
      )}
    </>
  );
}

export function SetupPanel({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action: ReactNode;
}) {
  return (
    <Stack gap="large-300">
      <Stack gap="small">
        <Heading as="h1" size="page">{title}</Heading>
        <Text tone="muted">{description}</Text>
      </Stack>
      <Stack gap="base">{action}</Stack>
    </Stack>
  );
}
