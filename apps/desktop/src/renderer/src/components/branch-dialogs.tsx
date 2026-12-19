import {
  Button,
  Callout,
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
  sx,
} from "@supadrive/ui";
import { useEffect, useState } from "react";

import { parseBranchConflicts } from "../../../shared/product-mappers";
import type { BranchSummary, LandBranchStrategy } from "../../../shared/product-types";
import { useCreateBranchMutation, useLandBranchMutation } from "../queries";
import { app } from "../styles/app.stylex";
import { ErrorMessage } from "./error-message";

export function ForkBranchDialog({
  open,
  onOpenChange,
  filespaceID,
  branches,
  defaultFromBranch = "main",
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filespaceID: string;
  branches: BranchSummary[];
  defaultFromBranch?: string;
  onCreated?: (branch: BranchSummary) => void;
}) {
  const createBranch = useCreateBranchMutation();
  const [name, setName] = useState("");
  const [fromBranch, setFromBranch] = useState(defaultFromBranch);

  const branchItems: Record<string, string> = {
    ...Object.fromEntries(branches.map((branch) => [branch.id, branch.id])),
    [fromBranch]: fromBranch,
  };

  useEffect(() => {
    if (open) {
      setFromBranch(defaultFromBranch);
    } else {
      setName("");
      createBranch.reset();
    }
  }, [defaultFromBranch, open]);

  async function submit() {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    const created = await createBranch.mutateAsync({
      filespaceID,
      name: trimmed,
      fromBranch,
    });
    onCreated?.(created);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fork branch</DialogTitle>
          <DialogDescription>Create a copy-on-write branch to work safely without touching main.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div {...sx(app.dialogBodyStack)}>
            <Field>
              <FieldLabel>Branch name</FieldLabel>
              <Input
                autoFocus
                placeholder="feat/edit-pass"
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void submit();
                  }
                }}
              />
            </Field>
            <Field>
              <FieldLabel>From branch</FieldLabel>
              <Select
                items={branchItems}
                value={fromBranch}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    setFromBranch(value);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.keys(branchItems).map((branchID) => (
                    <SelectItem key={branchID} value={branchID}>{branchID}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <ErrorMessage message={createBranch.error?.message} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!name.trim() || createBranch.isPending}
            loading={createBranch.isPending}
            onClick={() => void submit()}
          >
            Create branch
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const strategyLabels: Record<LandBranchStrategy, string> = {
  fail: "Fail on conflicts",
  source_wins: "Prefer source branch",
};

export function LandBranchDialog({
  open,
  onOpenChange,
  filespaceID,
  sourceBranchID,
  branches,
  onLanded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filespaceID: string;
  sourceBranchID: string;
  branches: BranchSummary[];
  onLanded?: (targetBranchID: string) => void;
}) {
  const landBranch = useLandBranchMutation();
  const [targetBranch, setTargetBranch] = useState("main");
  const [strategy, setStrategy] = useState<LandBranchStrategy>("fail");
  const targetItems: Record<string, string> = {
    main: "main",
    ...Object.fromEntries(branches.filter((branch) => branch.id !== sourceBranchID).map((branch) => [branch.id, branch.id])),
  };

  useEffect(() => {
    if (open) {
      setTargetBranch(targetItems.main ? "main" : Object.keys(targetItems)[0] ?? "main");
      setStrategy("fail");
      landBranch.reset();
    }
  }, [open, sourceBranchID]);

  const conflicts = parseBranchConflicts(landBranch.error);

  async function submit() {
    if (!sourceBranchID) {
      return;
    }
    const result = await landBranch.mutateAsync({
      filespaceID,
      branchID: sourceBranchID,
      targetBranch,
      strategy,
    });
    onLanded?.(result.targetBranchID);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Land “{sourceBranchID}”</DialogTitle>
          <DialogDescription>Apply changes from this branch onto the target branch.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div {...sx(app.dialogBodyStack)}>
            <Field>
              <FieldLabel>Target branch</FieldLabel>
              <Select
                items={targetItems}
                value={targetBranch}
                onValueChange={(value) => {
                  if (typeof value === "string") {
                    setTargetBranch(value);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.keys(targetItems).map((branchID) => (
                    <SelectItem key={branchID} value={branchID}>{branchID}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel>Conflict handling</FieldLabel>
              <Select
                items={strategyLabels}
                value={strategy}
                onValueChange={(value) => {
                  if (value === "fail" || value === "source_wins") {
                    setStrategy(value);
                  }
                }}
              >
                <SelectTrigger size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="fail">Fail on conflicts</SelectItem>
                  <SelectItem value="source_wins">Prefer source branch</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {conflicts.length > 0 ? (
              <Callout padding="sm" tone="danger">
                <Text size="sm" tone="danger" weight="medium">
                  {conflicts.length === 1
                    ? "1 conflict blocked landing this branch:"
                    : `${conflicts.length} conflicts blocked landing this branch:`}
                </Text>
                <div {...sx(app.conflictList)}>
                  {conflicts.map((conflict) => (
                    <div key={`${conflict.itemID}:${conflict.path}`} {...sx(app.conflictRow)}>
                      <Text size="sm" sx={app.monoText} weight="medium">{conflict.path}</Text>
                      <Text size="sm" tone="muted">{conflict.reason}</Text>
                    </div>
                  ))}
                </div>
              </Callout>
            ) : (
              <ErrorMessage message={landBranch.error?.message} />
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!sourceBranchID || landBranch.isPending}
            loading={landBranch.isPending}
            onClick={() => void submit()}
          >
            Land branch
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
