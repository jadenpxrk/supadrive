import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Text,
  sx,
} from "@supadrive/ui";
import { useEffect, useState } from "react";

import type { ProductFilespace } from "../../../shared/product-types";
import { spaceDeletionDelayDays, spaceDeletionPhrase } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import { useRequestLoginCodeMutation } from "../queries";
import { ErrorMessage } from "./error-message";

export function DeleteSpaceDialog({
  open,
  space,
  email,
  loading,
  error,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  space: ProductFilespace | null;
  email: string;
  loading: boolean;
  error?: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: (input: { confirmationPhrase: string; code: string }) => Promise<void>;
}) {
  const requestLoginCode = useRequestLoginCodeMutation();
  const [phrase, setPhrase] = useState("");
  const [code, setCode] = useState("");

  useEffect(() => {
    if (!open) {
      setPhrase("");
      setCode("");
      return;
    }
    const target = email.trim().toLowerCase();
    if (!target.includes("@")) {
      return;
    }
    void requestLoginCode.mutateAsync(target).catch(() => undefined);
  }, [open, email]);

  const normalizedCode = code.replace(/\D/g, "").slice(0, 6);
  const canSubmit = phrase === spaceDeletionPhrase && normalizedCode.length === 6 && !loading;

  async function submit() {
    if (!canSubmit) {
      return;
    }
    await onConfirm({ confirmationPhrase: phrase, code: normalizedCode });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} sx={app.confirmDialog}>
        <DialogHeader sx={app.confirmDialogHeader}>
          <DialogTitle>Delete {space?.name ?? "this Space"}?</DialogTitle>
          <DialogDescription>
            This Space stays available for {spaceDeletionDelayDays} days, then it is removed for everyone.
            Type <Text as="span" font="mono">{spaceDeletionPhrase}</Text> and the code sent to {email}.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div {...sx(app.confirmFields)}>
            <Field>
              <FieldLabel>Confirmation</FieldLabel>
              <Input
                autoFocus
                autoComplete="off"
                placeholder={spaceDeletionPhrase}
                spellCheck={false}
                sx={app.confirmPhrase}
                value={phrase}
                onChange={(event) => setPhrase(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void submit();
                  }
                }}
              />
            </Field>
            <Field>
              <FieldLabel>Sign-in code</FieldLabel>
              <InputOTP maxLength={6} value={normalizedCode} onChange={setCode}>
                <InputOTPGroup>
                  {Array.from({ length: 6 }, (_, index) => (
                    <InputOTPSlot key={index} index={index} />
                  ))}
                </InputOTPGroup>
              </InputOTP>
            </Field>
            <ErrorMessage message={error ?? requestLoginCode.error?.message} />
          </div>
        </DialogPanel>
        <DialogFooter sx={app.confirmDialogFooter}>
          <Button disabled={loading} variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canSubmit}
            loading={loading}
            variant="destructive"
            onClick={() => void submit()}
          >
            Schedule deletion
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
