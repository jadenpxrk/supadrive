import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogTitle, Field, FieldLabel, Input } from "@supadrive/ui";
import { useEffect, useState } from "react";

import { useCreateFilespaceMutation } from "../queries";
import { ErrorMessage } from "./error-message";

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

  useEffect(() => {
    if (!open) {
      setName("");
    }
  }, [open]);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    await createFilespace.mutateAsync({ workspaceID, name: trimmed });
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
