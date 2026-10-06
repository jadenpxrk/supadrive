import {
  Badge,
  Button,
  Card,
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
  Stack,
  sx,
  Tabs,
  TabsList,
  TabsTrigger,
  Text,
} from "@supadrive/ui";
import { useMemo, useRef, useState } from "react";

import type { WorkspaceAccess, WorkspaceMember } from "../../../shared/product-types";
import {
  directoryFilespaces,
  filterInvites,
  filterMembers,
  type AccessFilter,
  type DirectoryTab,
  type RoleFilter,
} from "../../../shared/workspace-directory";
import {
  useInviteMemberMutation,
  useRemoveMemberMutation,
  useRevokeInviteMutation,
  useSetMemberAccessMutation,
  useUpdateMemberRoleMutation,
  useWorkspaceDirectoryQuery,
} from "../queries";
import { app } from "../styles/app.stylex";
import { SetupInvites } from "./setup-invites";

const accessLabels: Record<WorkspaceAccess, string> = {
  none: "No access",
  read: "Can view",
  write: "Can edit",
};

const roleItems = { all: "Any role", owner: "Owners", member: "Members" };
const accessItems = { all: "Any access", write: "Can edit", read: "Can view", none: "No access" };
const inviteAccessItems = { read: "Can view", write: "Can edit" };

export function MembersSettings() {
  const directoryQuery = useWorkspaceDirectoryQuery();
  const inviteMember = useInviteMemberMutation();
  const revokeInvite = useRevokeInviteMutation();
  const removeMember = useRemoveMemberMutation();
  const updateRole = useUpdateMemberRoleMutation();
  const setMemberAccess = useSetMemberAccessMutation();
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<DirectoryTab>("all");
  const [role, setRole] = useState<RoleFilter>("all");
  const [access, setAccess] = useState<AccessFilter>("all");
  const [filespaceID, setFilespaceID] = useState("all");
  const [email, setEmail] = useState("");
  const [defaultAccess, setDefaultAccess] = useState<Exclude<WorkspaceAccess, "none">>("write");
  const [transferMember, setTransferMember] = useState<WorkspaceMember | null>(null);
  const [transferConfirmation, setTransferConfirmation] = useState("");
  const transferSubmissionInFlight = useRef(false);
  const directory = directoryQuery.data;
  const canManage = directoryQuery.data?.currentUserRole !== "member";
  const spaces = directoryFilespaces(directory?.members ?? []);
  const filespaceItems = useMemo(() => {
    const items: Record<string, string> = { all: "Any Space" };
    for (const space of spaces) {
      items[space.id] = space.name;
    }
    return items;
  }, [spaces]);

  const members = useMemo(
    () => filterMembers(directory?.members ?? [], {
      query,
      tab,
      role,
      access,
      filespaceID: filespaceID === "all" ? undefined : filespaceID,
    }),
    [access, directory?.members, filespaceID, query, role, tab],
  );
  const invites = useMemo(
    () => filterInvites(directory?.invites ?? [], { query, tab, role, access }),
    [access, directory?.invites, query, role, tab],
  );

  async function submitInvite() {
    const next = email.trim();
    if (!next) {
      return;
    }
    await inviteMember.mutateAsync({ email: next, defaultAccess });
    setEmail("");
  }

  async function transferOwnership() {
    if (
      !transferMember
      || transferConfirmation !== transferMember.email
      || transferSubmissionInFlight.current
      || updateRole.isPending
    ) {
      return;
    }
    transferSubmissionInFlight.current = true;
    try {
      await updateRole.mutateAsync({ userID: transferMember.userID, role: "owner" });
      setTransferMember(null);
      setTransferConfirmation("");
    } finally {
      transferSubmissionInFlight.current = false;
    }
  }

  const selectedSpaceName = filespaceID === "all"
    ? null
    : spaces.find((space) => space.id === filespaceID)?.name ?? null;

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Members</Text>
          <Text size="sm" tone="muted">
            {selectedSpaceName
              ? `Invite by email. They join this workspace and get ${accessLabels[defaultAccess].toLowerCase()} on ${selectedSpaceName}. Change Space access on a member's row.`
              : "Invite by email. They join this workspace and get access to your Spaces. Change a member's Space access on their row."}
          </Text>
        </div>
        {canManage ? (
          <div {...sx(app.inviteForm)}>
            <Input
              aria-label="Invite email"
              sx={app.inviteEmail}
              placeholder="teammate@studio.com"
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  void submitInvite();
                }
              }}
            />
            <Select
              items={inviteAccessItems}
              value={defaultAccess}
              onValueChange={(value) => {
                if (value === "read" || value === "write") {
                  setDefaultAccess(value);
                }
              }}
            >
              <SelectTrigger sx={app.selectWidth}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="write">Can edit</SelectItem>
                <SelectItem value="read">Can view</SelectItem>
              </SelectContent>
            </Select>
            <Button
              disabled={!email.trim() || inviteMember.isPending}
              loading={inviteMember.isPending}
              onClick={() => void submitInvite()}
            >
              Invite
            </Button>
          </div>
        ) : null}
        {inviteMember.error ? (
          <Text size="sm" tone="danger">
            {inviteMember.error.message}
          </Text>
        ) : null}
        <div {...sx(app.filterToolbar)}>
          <Input
            sx={app.searchGrow}
            placeholder="Filter members and invites"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <Tabs
            value={tab}
            onValueChange={(value) => {
              if (value === "all" || value === "members" || value === "pending") {
                setTab(value);
              }
            }}
          >
            <TabsList variant="line">
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="members">Members</TabsTrigger>
              <TabsTrigger value="pending">Pending</TabsTrigger>
            </TabsList>
          </Tabs>
          <Select
            items={roleItems}
            value={role}
            onValueChange={(value) => {
              if (value === "all" || value === "owner" || value === "member") {
                setRole(value);
              }
            }}
          >
            <SelectTrigger sx={app.selectWidth}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any role</SelectItem>
              <SelectItem value="owner">Owners</SelectItem>
              <SelectItem value="member">Members</SelectItem>
            </SelectContent>
          </Select>
          <Select
            items={accessItems}
            value={access}
            onValueChange={(value) => {
              if (value === "all" || value === "write" || value === "read" || value === "none") {
                setAccess(value);
              }
            }}
          >
            <SelectTrigger sx={app.selectWidth}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any access</SelectItem>
              <SelectItem value="write">Can edit</SelectItem>
              <SelectItem value="read">Can view</SelectItem>
              <SelectItem value="none">No access</SelectItem>
            </SelectContent>
          </Select>
          {spaces.length > 0 ? (
            <Select
              items={filespaceItems}
              value={filespaceID}
              onValueChange={(value) => {
                if (typeof value === "string") {
                  setFilespaceID(value);
                }
              }}
            >
              <SelectTrigger sx={app.selectWidth}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Any Space</SelectItem>
                {spaces.map((space) => (
                  <SelectItem key={space.id} value={space.id}>{space.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        {directoryQuery.isLoading ? (
          <Card size="flush">
            <div {...sx(app.emptyMembers)}>
              <Text size="sm" tone="muted">Loading members…</Text>
            </div>
          </Card>
        ) : members.length === 0 && invites.length === 0 ? (
          <Card size="flush">
            <div {...sx(app.emptyMembers)}>
              <Text size="sm" tone="muted">
                {query.trim() || tab !== "all" || role !== "all" || access !== "all" || filespaceID !== "all"
                  ? "No matching people."
                  : canManage
                    ? "No members yet. Invite someone above."
                    : "No members yet."}
              </Text>
            </div>
          </Card>
        ) : (
        <Card size="flush">
              {members.map((member, index) => {
                const visibleAccess = filespaceID === "all"
                  ? member.access
                  : member.access.filter((entry) => entry.fileSpaceID === filespaceID);
                const isSelf = member.userID === directory?.currentUserID;
                return (
                  <article key={member.userID} {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}>
                    <div {...sx(app.rowBody)}>
                      <Stack direction="inline" gap="small-200" alignItems="center">
                        <Text truncate weight="medium">{member.email}</Text>
                        <Badge variant="secondary" size="xs">{member.role === "owner" ? "Owner" : "Member"}</Badge>
                      </Stack>
                      <Text size="sm" tone="muted">
                        {member.role === "owner"
                          ? "Full access to every Space"
                          : visibleAccess
                            .filter((entry) => entry.access !== "none")
                            .map((entry) => `${entry.fileSpaceName}: ${accessLabels[entry.access]}`)
                            .join(" · ") || "No Space access"}
                      </Text>
                    </div>
                    {isSelf && member.role !== "owner" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={removeMember.isPending}
                        onClick={() => void removeMember.mutateAsync(member.userID)}
                      >
                        Leave
                      </Button>
                    ) : null}
                    {canManage && !isSelf ? (
                      <div {...sx(app.memberAccess)}>
                        {member.role !== "owner"
                          ? visibleAccess.map((entry) => (
                            <Select
                              key={entry.fileSpaceID}
                              items={accessLabels}
                              value={entry.access}
                              onValueChange={(value) => {
                                if (value === "none" || value === "read" || value === "write") {
                                  void setMemberAccess.mutateAsync({
                                    fileSpaceID: entry.fileSpaceID,
                                    userID: member.userID,
                                    access: value,
                                  });
                                }
                              }}
                            >
                              <SelectTrigger sx={app.selectWidth} size="sm">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="write">Can edit</SelectItem>
                                <SelectItem value="read">Can view</SelectItem>
                                <SelectItem value="none">No access</SelectItem>
                              </SelectContent>
                            </Select>
                          ))
                          : null}
                        {member.role === "member" ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              updateRole.reset();
                              setTransferConfirmation("");
                              setTransferMember(member);
                            }}
                          >
                            Transfer ownership
                          </Button>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={removeMember.isPending}
                          onClick={() => void removeMember.mutateAsync(member.userID)}
                        >
                          Remove
                        </Button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
              {invites.map((invite, index) => (
                <article
                  key={invite.id}
                  {...sx([app.settingsRow, (members.length > 0 || index > 0) && app.settingsRowBorder])}
                >
                  <div {...sx(app.rowBody)}>
                    <Stack direction="inline" gap="small-200" alignItems="center">
                      <Text truncate weight="medium">{invite.email}</Text>
                      <Badge variant="outline" size="xs">{invite.status === "expired" ? "Expired" : "Pending"}</Badge>
                    </Stack>
                    <Text size="sm" tone="muted">
                      Invite sent · {accessLabels[invite.defaultAccess]} on new Spaces
                    </Text>
                  </div>
                  {canManage ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={revokeInvite.isPending}
                      onClick={() => void revokeInvite.mutateAsync(invite.id)}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </article>
              ))}
        </Card>
        )}
        {removeMember.error || updateRole.error || setMemberAccess.error || revokeInvite.error ? (
          <Text size="sm" tone="danger">
            {removeMember.error?.message
              ?? updateRole.error?.message
              ?? setMemberAccess.error?.message
              ?? revokeInvite.error?.message}
          </Text>
        ) : null}
      </section>
      {directory?.teamID ? <SetupInvites excludeTeamID={directory.teamID} /> : null}
      <Dialog
        open={transferMember !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTransferMember(null);
            setTransferConfirmation("");
          }
        }}
      >
        <DialogContent showCloseButton={false} sx={app.confirmDialog}>
          <DialogHeader sx={app.confirmDialogHeader}>
            <DialogTitle>Transfer ownership to {transferMember?.email}?</DialogTitle>
            <DialogDescription>
              This permanently makes this person the only owner. You become a member, and the new owner can remove you.
              Type their email address to confirm.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Field>
              <FieldLabel>New owner email</FieldLabel>
              <Input
                autoFocus
                autoComplete="off"
                placeholder={transferMember?.email}
                spellCheck={false}
                value={transferConfirmation}
                onChange={(event) => setTransferConfirmation(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void transferOwnership();
                  }
                }}
              />
            </Field>
            {updateRole.error ? <Text size="sm" tone="danger">{updateRole.error.message}</Text> : null}
          </DialogPanel>
          <DialogFooter sx={app.confirmDialogFooter}>
            <Button variant="outline" disabled={updateRole.isPending} onClick={() => setTransferMember(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={updateRole.isPending}
              disabled={!transferMember || transferConfirmation !== transferMember.email || updateRole.isPending}
              onClick={() => void transferOwnership()}
            >
              Transfer ownership
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
