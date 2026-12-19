import {
  Badge,
  Button,
  Callout,
  Card,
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

import type { CreatedAccessKey, ProductFilespace, WorkspaceAccess } from "../../../shared/product-types";
import {
  useAccessKeysQuery,
  useBranchesQuery,
  useCreateAccessKeyMutation,
  useRevokeAccessKeyMutation,
} from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

type KeyAccess = Exclude<WorkspaceAccess, "none">;

const accessLabels: Record<KeyAccess, string> = {
  read: "Read only",
  write: "Read & write",
};

const expiryLabels: Record<string, string> = {
  never: "No expiry",
  "86400": "24 hours",
  "604800": "7 days",
  "2592000": "30 days",
  "7776000": "90 days",
  "31536000": "1 year",
};

export function AccessKeysSettings({
  filespaces,
  currentFilespaceID,
}: {
  filespaces: ProductFilespace[];
  currentFilespaceID: string | null;
}) {
  const defaultSpaceID = currentFilespaceID ?? filespaces[0]?.id ?? "";
  const [selectedSpaceID, setSelectedSpaceID] = useState(defaultSpaceID);
  const [name, setName] = useState("");
  const [access, setAccess] = useState<KeyAccess>("read");
  const [branchID, setBranchID] = useState("all");
  const [expiry, setExpiry] = useState("never");
  const [createdKey, setCreatedKey] = useState<CreatedAccessKey | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!selectedSpaceID && defaultSpaceID) {
      setSelectedSpaceID(defaultSpaceID);
    }
  }, [defaultSpaceID, selectedSpaceID]);

  const keysQuery = useAccessKeysQuery(selectedSpaceID, Boolean(selectedSpaceID));
  const branchesQuery = useBranchesQuery(selectedSpaceID, Boolean(selectedSpaceID));
  const createKey = useCreateAccessKeyMutation();
  const revokeKey = useRevokeAccessKeyMutation();

  const spaceItems = Object.fromEntries(filespaces.map((space) => [space.id, space.name]));
  const branchItems = {
    all: "All branches",
    ...Object.fromEntries((branchesQuery.data ?? []).map((branch) => [branch.id, branch.id])),
  };

  async function submitCreate() {
    const trimmed = name.trim();
    if (!trimmed || !selectedSpaceID) {
      return;
    }
    const created = await createKey.mutateAsync({
      filespaceID: selectedSpaceID,
      name: trimmed,
      access,
      ...(branchID !== "all" ? { branchID } : {}),
      ...(expiry !== "never" ? { expiresInSeconds: Number(expiry) } : {}),
    });
    setCreatedKey(created);
    setCopied(false);
    setName("");
  }

  async function copySecret(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const keys = keysQuery.data ?? [];

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.inlineFieldRow)}>
          <div {...sx(app.settingsIntro)}>
            <Text weight="medium">Access Keys</Text>
            <Text size="sm" tone="muted">
              Create scoped keys for CI, scripts, and agents with read or write access to a Space or branch.
            </Text>
          </div>
          {filespaces.length > 1 ? (
            <Select
              items={spaceItems}
              value={selectedSpaceID}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  setSelectedSpaceID(value);
                  setBranchID("all");
                  setCreatedKey(null);
                }
              }}
            >
              <SelectTrigger sx={app.selectWidth} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {filespaces.map((space) => (
                  <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        {filespaces.length === 0 ? (
          <Card size="flush">
            <article {...sx(app.settingsRow)}>
              <div {...sx(app.rowBody)}>
                <Text weight="medium">No Spaces yet</Text>
                <Text size="sm" tone="muted">Create a Space before generating access keys.</Text>
              </div>
            </article>
          </Card>
        ) : (
          <>
            <Card>
              <div {...sx(app.keyCreateRow)}>
                <Input
                  aria-label="Access key name"
                  placeholder="ci-deploy"
                  size="sm"
                  sx={app.keyNameInput}
                  value={name}
                  onChange={(event) => setName(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      void submitCreate();
                    }
                  }}
                />
                <Select
                  items={accessLabels}
                  value={access}
                  onValueChange={(value) => {
                    if (value === "read" || value === "write") {
                      setAccess(value);
                    }
                  }}
                >
                  <SelectTrigger aria-label="Key permission" size="sm" sx={app.selectWidth}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="read">Read only</SelectItem>
                    <SelectItem value="write">Read & write</SelectItem>
                  </SelectContent>
                </Select>
                <Select
                  items={branchItems}
                  value={branchID}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      setBranchID(value);
                    }
                  }}
                >
                  <SelectTrigger aria-label="Branch scope" size="sm" sx={app.branchSelect}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(branchItems).map(([id, label]) => (
                      <SelectItem key={id} value={id}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  items={expiryLabels}
                  value={expiry}
                  onValueChange={(value) => {
                    if (typeof value === "string") {
                      setExpiry(value);
                    }
                  }}
                >
                  <SelectTrigger aria-label="Key expiry" size="sm" sx={app.keyExpirySelect}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(expiryLabels).map(([value, label]) => (
                      <SelectItem key={value} value={value}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={!name.trim() || createKey.isPending}
                  loading={createKey.isPending}
                  onClick={() => void submitCreate()}
                >
                  Create key
                </Button>
              </div>
            </Card>

            {createdKey ? (
              <Callout padding="sm" tone="muted">
                <div {...sx(app.inlineFieldRow)}>
                  <Text size="sm" weight="medium">
                    Copy this secret now. You will not be able to view it again.
                  </Text>
                  <Button size="sm" variant="ghost" onClick={() => setCreatedKey(null)}>
                    Dismiss
                  </Button>
                </div>
                <div {...sx(app.secretBox)}>
                  <span>{createdKey.secret}</span>
                  <Button size="sm" variant="outline" onClick={() => void copySecret(createdKey.secret)}>
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </Callout>
            ) : null}

            <ErrorMessage message={createKey.error?.message ?? revokeKey.error?.message ?? keysQuery.error?.message} />

            <Card size="flush">
              {keysQuery.isLoading ? (
                <article {...sx(app.settingsRow)}>
                  <Text size="sm" tone="muted">Loading access keys…</Text>
                </article>
              ) : keys.length === 0 ? (
                <article {...sx(app.settingsRow)}>
                  <div {...sx(app.rowBody)}>
                    <Text weight="medium">No access keys yet</Text>
                    <Text size="sm" tone="muted">
                      Create a key above to grant scoped API or CLI access to this Space.
                    </Text>
                  </div>
                </article>
              ) : (
                keys.map((key, index) => {
                  const isRevoked = Boolean(key.revokedAt);
                  const revokingThis = revokeKey.isPending && revokeKey.variables?.keyID === key.id;
                  return (
                    <article
                      key={key.id}
                      {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}
                    >
                      <div {...sx(app.rowBody)}>
                        <Stack alignItems="center" direction="inline" gap="small-200">
                          <Text weight="medium">{key.name}</Text>
                          <Badge size="xs" variant="secondary">
                            {key.access === "write" ? "Write" : "Read"}
                          </Badge>
                          <Badge size="xs" variant="outline">
                            {key.branchID ?? "All branches"}
                          </Badge>
                          {isRevoked ? <Badge size="xs" variant="outline">Revoked</Badge> : null}
                        </Stack>
                        <Text size="sm" sx={app.monoText} tone="muted">
                          {key.keyPrefix}
                          {" · "}
                          {key.expiresAt
                            ? `Expires ${new Date(key.expiresAt).toLocaleDateString()}`
                            : "No expiry"}
                          {key.lastUsedAt
                            ? ` · Last used ${new Date(key.lastUsedAt).toLocaleDateString()}`
                            : ""}
                        </Text>
                      </div>
                      {!isRevoked ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={revokeKey.isPending}
                          loading={revokingThis}
                          onClick={() => void revokeKey.mutateAsync({ filespaceID: selectedSpaceID, keyID: key.id })}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </article>
                  );
                })
              )}
            </Card>
          </>
        )}
      </section>
    </div>
  );
}
