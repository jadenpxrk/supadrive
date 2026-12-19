import { Badge, Button, Callout, Card, Stack, Text, sx } from "@supadrive/ui";
import { useEffect, useState } from "react";

import type { EncryptionMode, ProductFilespace } from "../../../shared/product-types";
import { useRotateFileSpaceEncryptionKeyMutation, useWorkspaceDirectoryQuery } from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

const encryptionModeLabels: Record<EncryptionMode, string> = {
  none: "Not encrypted",
  managed_kms: "Managed KMS",
  client_e2ee: "End-to-end",
};

export function EncryptionSettings({ filespace }: { filespace?: ProductFilespace }) {
  const directoryQuery = useWorkspaceDirectoryQuery();
  const isOwner = directoryQuery.data?.currentUserRole === "owner";
  const rotateKey = useRotateFileSpaceEncryptionKeyMutation();
  const [confirming, setConfirming] = useState(false);
  const filespaceID = filespace?.id;

  useEffect(() => {
    setConfirming(false);
    rotateKey.reset();
  }, [filespaceID]);

  if (!filespace) {
    return null;
  }

  const mode = filespace.encryptionMode ?? "none";
  const isManagedKMS = mode === "managed_kms";
  const dekVersion = rotateKey.data?.dekVersion ?? filespace.dekVersion;

  return (
    <section {...sx(app.settingsSection)}>
      <div {...sx(app.settingsIntro)}>
        <Text weight="medium">Encryption</Text>
        <Text size="sm" tone="muted">
          Encryption for {filespace.name}.
        </Text>
      </div>
      <Card size="flush">
        <article {...sx(app.settingsRow)}>
          <div {...sx(app.rowBody)}>
            <Stack alignItems="center" direction="inline" gap="small-200">
              <Text weight="medium">{encryptionModeLabels[mode]}</Text>
              {isManagedKMS && dekVersion !== undefined ? (
                <Badge size="xs" variant="secondary">DEK v{dekVersion}</Badge>
              ) : null}
            </Stack>
            <Text size="sm" tone="muted">
              {isManagedKMS
                ? confirming
                  ? "New files use the new key. Existing files stay readable."
                  : "Rotate the data key to encrypt new files under a fresh key."
                : "Key rotation is available for Spaces that use managed KMS encryption."}
            </Text>
          </div>
          {isManagedKMS && isOwner ? (
            confirming ? (
              <Stack alignItems="center" direction="inline" gap="small-200">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rotateKey.isPending}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  loading={rotateKey.isPending}
                  onClick={() => rotateKey.mutate(filespace.id, { onSuccess: () => setConfirming(false) })}
                >
                  Confirm rotation
                </Button>
              </Stack>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  rotateKey.reset();
                  setConfirming(true);
                }}
              >
                Rotate key
              </Button>
            )
          ) : null}
        </article>
      </Card>
      {rotateKey.data && !rotateKey.error ? (
        <Callout padding="sm" tone="muted">
          <Text size="sm">Key rotated. New files use DEK v{rotateKey.data.dekVersion}.</Text>
        </Callout>
      ) : null}
      <ErrorMessage message={rotateKey.error?.message} />
    </section>
  );
}
