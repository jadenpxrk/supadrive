import {
  Badge,
  Button,
  Callout,
  Card,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Stack,
  Text,
  sx,
} from "@supadrive/ui";
import { useEffect, useState } from "react";

import {
  useResetTeamStorageMutation,
  useTeamStorageQuery,
  useUpdateTeamStorageMutation,
  useWorkspaceDirectoryQuery,
} from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

type AuthMode = "keys" | "iam";

const authModeLabels: Record<AuthMode, string> = {
  keys: "Access key & secret",
  iam: "IAM role ARN",
};

export function StorageSettings() {
  const directoryQuery = useWorkspaceDirectoryQuery();
  const isOwner = directoryQuery.data?.currentUserRole === "owner";
  const storageQuery = useTeamStorageQuery(isOwner);
  const updateStorage = useUpdateTeamStorageMutation();
  const resetStorage = useResetTeamStorageMutation();

  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("");
  const [endpointURL, setEndpointURL] = useState("");
  const [prefix, setPrefix] = useState("tenants");
  const [authMode, setAuthMode] = useState<AuthMode>("keys");
  const [accessKeyID, setAccessKeyID] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [iamRoleArn, setIamRoleArn] = useState("");
  const [kmsKeyArn, setKmsKeyArn] = useState("");
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const config = storageQuery.data;

  useEffect(() => {
    if (!config) {
      return;
    }
    setBucket(config.isCustom ? config.bucket : "");
    setRegion(config.isCustom ? config.region : "");
    setEndpointURL(config.isCustom ? config.endpointURL ?? "" : "");
    setPrefix(config.prefix || "tenants");
    setIamRoleArn(config.iamRoleArn ?? "");
    setKmsKeyArn(config.kmsKeyArn ?? "");
    setAuthMode(config.iamRoleArn && !config.hasCredentials ? "iam" : "keys");
  }, [config]);

  async function submitSave() {
    setSavedMessage(null);
    await updateStorage.mutateAsync({
      bucket: bucket.trim(),
      region: region.trim(),
      ...(endpointURL.trim() ? { endpointURL: endpointURL.trim() } : {}),
      prefix: prefix.trim() || "tenants",
      ...(authMode === "keys"
        ? {
          ...(accessKeyID.trim() ? { accessKeyID: accessKeyID.trim() } : {}),
          ...(secretAccessKey.trim() ? { secretAccessKey: secretAccessKey.trim() } : {}),
        }
        : { iamRoleArn: iamRoleArn.trim() }),
      ...(kmsKeyArn.trim() ? { kmsKeyArn: kmsKeyArn.trim() } : {}),
    });
    setAccessKeyID("");
    setSecretAccessKey("");
    setSavedMessage("Custom storage settings saved.");
  }

  async function submitReset() {
    setSavedMessage(null);
    await resetStorage.mutateAsync();
    setAccessKeyID("");
    setSecretAccessKey("");
    setSavedMessage("Reset to managed default storage.");
  }

  const canSave = Boolean(bucket.trim() && region.trim())
    && (authMode === "iam"
      ? Boolean(iamRoleArn.trim())
      : Boolean(accessKeyID.trim() && secretAccessKey.trim()));

  if (!directoryQuery.isLoading && !isOwner) {
    return (
      <div {...sx(app.settingsPage)}>
        <section {...sx(app.settingsSection)}>
          <div {...sx(app.settingsIntro)}>
            <Text weight="medium">Storage</Text>
            <Text size="sm" tone="muted">
              Only workspace owners can view or configure custom object storage.
            </Text>
          </div>
          <Card size="flush">
            <article {...sx(app.settingsRow)}>
              <div {...sx(app.rowBody)}>
                <Text weight="medium">Managed by workspace owner</Text>
                <Text size="sm" tone="muted">
                  Ask an owner to review or update this workspace's bucket configuration.
                </Text>
              </div>
            </article>
          </Card>
        </section>
      </div>
    );
  }

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Storage</Text>
          <Text size="sm" tone="muted">
            Use Supadrive managed storage or connect your own S3-compatible bucket (AWS S3, Cloudflare R2, MinIO).
          </Text>
        </div>
        <Card size="flush">
          {storageQuery.isLoading || directoryQuery.isLoading ? (
            <article {...sx(app.settingsRow)}>
              <Text size="sm" tone="muted">Loading storage configuration…</Text>
            </article>
          ) : config ? (
            <>
              <article {...sx(app.settingsRow)}>
                <div {...sx(app.rowBody)}>
                  <Stack alignItems="center" direction="inline" gap="small-200">
                    <Text weight="medium">Active backend</Text>
                    <Badge size="xs" variant={config.isCustom ? "secondary" : "outline"}>
                      {config.isCustom ? "Custom bucket" : "Managed default"}
                    </Badge>
                  </Stack>
                  <Text size="sm" sx={app.breakAll} tone="muted">
                    {config.bucket} ({config.region})
                    {config.endpointURL ? ` · ${config.endpointURL}` : ""}
                    {config.prefix ? ` · prefix ${config.prefix}` : ""}
                  </Text>
                </div>
                {config.isCustom ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resetStorage.isPending || updateStorage.isPending}
                    loading={resetStorage.isPending}
                    onClick={() => void submitReset()}
                  >
                    Reset to default
                  </Button>
                ) : null}
              </article>
              <article {...sx([app.settingsRow, app.settingsRowBorder])}>
                <div {...sx(app.rowBody)}>
                  <Text weight="medium">Authentication</Text>
                  <Text size="sm" sx={app.breakAll} tone="muted">
                    {config.hasCredentials
                      ? "Access key credentials configured"
                      : config.iamRoleArn
                        ? `IAM role: ${config.iamRoleArn}`
                        : "Managed service credentials"}
                    {config.kmsKeyArn ? ` · KMS: ${config.kmsKeyArn}` : ""}
                  </Text>
                </div>
              </article>
            </>
          ) : null}
        </Card>
      </section>

      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Configure custom S3-compatible bucket</Text>
          <Text size="sm" tone="muted">
            Bucket access is validated before saving. Credentials are encrypted at rest.
          </Text>
        </div>
        <Card size="flush">
          <div {...sx(app.formStack)}>
            <div {...sx(app.formGrid)}>
              <Field>
                <FieldLabel>Bucket</FieldLabel>
                <Input
                  placeholder="my-team-supadrive"
                  size="sm"
                  value={bucket}
                  onChange={(event) => setBucket(event.currentTarget.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Region</FieldLabel>
                <Input
                  placeholder="us-east-1"
                  size="sm"
                  value={region}
                  onChange={(event) => setRegion(event.currentTarget.value)}
                />
              </Field>
            </div>
            <div {...sx(app.formGrid)}>
              <Field>
                <FieldLabel>Endpoint URL (optional)</FieldLabel>
                <Input
                  placeholder="https://<account>.r2.cloudflarestorage.com"
                  size="sm"
                  value={endpointURL}
                  onChange={(event) => setEndpointURL(event.currentTarget.value)}
                />
              </Field>
              <Field>
                <FieldLabel>Object prefix</FieldLabel>
                <Input
                  placeholder="tenants"
                  size="sm"
                  value={prefix}
                  onChange={(event) => setPrefix(event.currentTarget.value)}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel>Authentication mode</FieldLabel>
              <Select
                items={authModeLabels}
                value={authMode}
                onValueChange={(value) => {
                  if (value === "keys" || value === "iam") {
                    setAuthMode(value);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="keys">Access key & secret</SelectItem>
                  <SelectItem value="iam">IAM role ARN</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {authMode === "keys" ? (
              <div {...sx(app.formGrid)}>
                <Field>
                  <FieldLabel>Access Key ID</FieldLabel>
                  <Input
                    autoComplete="off"
                    placeholder="AKIA..."
                    size="sm"
                    value={accessKeyID}
                    onChange={(event) => setAccessKeyID(event.currentTarget.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel>Secret Access Key</FieldLabel>
                  <Input
                    autoComplete="off"
                    placeholder="••••••••"
                    size="sm"
                    type="password"
                    value={secretAccessKey}
                    onChange={(event) => setSecretAccessKey(event.currentTarget.value)}
                  />
                </Field>
              </div>
            ) : (
              <Field>
                <FieldLabel>IAM Role ARN</FieldLabel>
                <Input
                  placeholder="arn:aws:iam::123456789012:role/supadrive-storage"
                  size="sm"
                  value={iamRoleArn}
                  onChange={(event) => setIamRoleArn(event.currentTarget.value)}
                />
              </Field>
            )}
            <Field>
              <FieldLabel>KMS Key ARN (optional)</FieldLabel>
              <Input
                placeholder="arn:aws:kms:us-east-1:123456789012:key/..."
                size="sm"
                value={kmsKeyArn}
                onChange={(event) => setKmsKeyArn(event.currentTarget.value)}
              />
              <FieldDescription>
                Optional default key ARN used for server-side envelope encryption.
              </FieldDescription>
            </Field>
            <div {...sx(app.inlineFieldRow)}>
              <Text size="sm" tone="muted">
                Changes apply to new storage grants for this workspace.
              </Text>
              <Button
                size="sm"
                disabled={!canSave || updateStorage.isPending || resetStorage.isPending}
                loading={updateStorage.isPending}
                onClick={() => void submitSave()}
              >
                Save storage config
              </Button>
            </div>
          </div>
        </Card>
        {savedMessage ? (
          <Callout padding="sm" tone="muted">
            <Text size="sm">{savedMessage}</Text>
          </Callout>
        ) : null}
        <ErrorMessage
          message={updateStorage.error?.message ?? resetStorage.error?.message ?? storageQuery.error?.message}
        />
      </section>
    </div>
  );
}
