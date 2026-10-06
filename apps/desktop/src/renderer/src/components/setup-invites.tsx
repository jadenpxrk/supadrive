import { Button, Card, sx, Text } from "@supadrive/ui";

import { useAcceptInviteMutation, usePendingInvitesQuery } from "../queries";
import { app } from "../styles/app.stylex";

export function SetupInvites({ excludeTeamID }: { excludeTeamID?: string }) {
  const pendingQuery = usePendingInvitesQuery();
  const acceptInvite = useAcceptInviteMutation();
  const invites = (pendingQuery.data ?? []).filter((invite) => {
    if (invite.status !== "pending") {
      return false;
    }
    if (excludeTeamID && invite.teamID === excludeTeamID) {
      return false;
    }
    return true;
  });

  if (pendingQuery.isLoading || invites.length === 0) {
    return null;
  }

  return (
    <section {...sx(app.settingsSection)}>
      <div {...sx(app.settingsIntro)}>
        <Text weight="medium">Pending invites</Text>
        <Text size="sm" tone="muted">
          Join a workspace you were invited to.
        </Text>
      </div>
      <Card size="flush">
        {invites.map((invite, index) => (
          <article key={invite.id} {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text truncate weight="medium">{invite.teamName}</Text>
              <Text size="sm" tone="muted">
                Invited as {invite.role === "owner" ? "an owner" : "a member"}
              </Text>
            </div>
            <Button
              size="sm"
              disabled={acceptInvite.isPending}
              loading={acceptInvite.isPending && acceptInvite.variables === invite.id}
              onClick={() => void acceptInvite.mutateAsync(invite.id)}
            >
              Accept
            </Button>
          </article>
        ))}
        {acceptInvite.error ? (
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <Text size="sm" tone="danger">{acceptInvite.error.message}</Text>
          </article>
        ) : null}
      </Card>
    </section>
  );
}
