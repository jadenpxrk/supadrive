import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Text,
  sx,
} from "@supadrive/ui";
import { IconChevronDown as ChevronDown, IconChevronRight as ChevronRight } from "@tabler/icons-react";
import { useEffect, useState } from "react";

import type { EncryptionMode } from "../../../shared/product-types";
import { useCreateFilespaceMutation } from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

const encryptionLabels: Record<Exclude<EncryptionMode, "client_e2ee">, string> = {
  none: "Standard (none)",
  managed_kms: "Managed KMS",
};

export function NewSpaceDialog({
  open,
  onOpenChange,
  workspaceID,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceID: string;
}) {
  const createFilespace = useCreateFilespaceMutation();
  const [name, setName] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [encryptionMode, setEncryptionMode] = useState<Exclude<EncryptionMode, "client_e2ee">>("none");
  const [kmsKeyArn, setKmsKeyArn] = useState("");

  useEffect(() => {
    if (!open) {
      setName("");
      setAdvancedOpen(false);
      setCaseSensitive(false);
      setEncryptionMode("none");
      setKmsKeyArn("");
      createFilespace.reset();
    }
  }, [open]);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    const trimmedArn = kmsKeyArn.trim();
    await createFilespace.mutateAsync({
      workspaceID,
      name: trimmed,
      ...(caseSensitive ? { caseSensitive: true } : {}),
      ...(encryptionMode !== "none" ? { encryptionMode } : {}),
      ...(encryptionMode === "managed_kms" && trimmedArn ? { kmsKeyArn: trimmedArn } : {}),
    });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New Space</DialogTitle>
          <DialogDescription>Name a Space Supadrive can sync on this Mac.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Field>
            <FieldLabel>Space name</FieldLabel>
            <Input
              autoFocus
              placeholder="Shared media"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void submit();
                }
              }}
            />
          </Field>
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger render={<button type="button" {...sx(app.advancedToggle)} />}>
              {advancedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span>Advanced options</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div {...sx(app.advancedPanel)}>
                <div {...sx(app.inlineFieldRow)}>
                  <div {...sx(app.rowBody)}>
                    <Text size="sm" weight="medium">Case-sensitive paths</Text>
                    <Text size="sm" tone="muted">
                      Treat File.txt and file.txt as distinct POSIX paths.
                    </Text>
                  </div>
                  <Switch
                    aria-label="Case-sensitive paths"
                    checked={caseSensitive}
                    onCheckedChange={setCaseSensitive}
                    size="sm"
                  />
                </div>
                <Field>
                  <FieldLabel>Drive encryption</FieldLabel>
                  <Select
                    items={encryptionLabels}
                    value={encryptionMode}
                    onValueChange={(value) => {
                      if (value === "none" || value === "managed_kms") {
                        setEncryptionMode(value);
                      }
                    }}
                  >
                    <SelectTrigger size="sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Standard (none)</SelectItem>
                      <SelectItem value="managed_kms">Managed KMS</SelectItem>
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    Encrypts data keys with a managed KMS key when enabled.
                  </FieldDescription>
                </Field>
                {encryptionMode === "managed_kms" ? (
                  <Field>
                    <FieldLabel>AWS KMS Key ARN (optional)</FieldLabel>
                    <Input
                      size="sm"
                      placeholder="arn:aws:kms:us-east-1:123456789012:key/..."
                      value={kmsKeyArn}
                      onChange={(event) => setKmsKeyArn(event.currentTarget.value)}
                    />
                  </Field>
                ) : null}
              </div>
            </CollapsibleContent>
          </Collapsible>
          <ErrorMessage message={createFilespace.error?.message} />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!name.trim() || createFilespace.isPending}
            loading={createFilespace.isPending}
            onClick={() => void submit()}
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
