import {
  Badge,
  Card,
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
  sx,
  Text,
} from "@supadrive/ui";

import { formatBytes, storageUsagePercent, workspacePlanCatalog } from "../../../shared/workspace-directory";
import { useWorkspaceDirectoryQuery } from "../queries";
import { app } from "../styles/app.stylex";

export function PlanSettings() {
  const directoryQuery = useWorkspaceDirectoryQuery();
  const usage = directoryQuery.data?.usage;
  const pendingCount = directoryQuery.data?.invites.filter((invite) => invite.status === "pending").length ?? 0;
  const occupiedSeats = (usage?.memberCount ?? 0) + pendingCount;
  const storagePercent = usage ? storageUsagePercent(usage.usedBytes, usage.quotaBytes) : 0;
  const currentPlanID = usage?.planID ?? "starter";

  return (
    <div {...sx(app.settingsPage)}>
      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Plan</Text>
          <Text size="sm" tone="muted">
            Seats include pooled storage. Checkout is not connected yet.
          </Text>
        </div>
        <Card size="flush">
          <article {...sx(app.settingsRow)}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Current plan</Text>
              <Text size="sm" tone="muted">
                {workspacePlanCatalog.find((plan) => plan.id === currentPlanID)?.name ?? "Supadrive Starter"}
              </Text>
            </div>
            <Text size="sm" tone="muted">
              {usage ? `${usage.memberCount} / ${usage.maxMembers} seats` : "—"}
            </Text>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Seats in use</Text>
              <Text size="sm" tone="muted">
                {usage
                  ? `${occupiedSeats} of ${usage.maxMembers} · ${pendingCount} pending invite${pendingCount === 1 ? "" : "s"}`
                  : "Loading seats…"}
              </Text>
            </div>
          </article>
          <article {...sx([app.settingsRow, app.settingsRowBorder])}>
            <div {...sx(app.rowBody)}>
              <Text weight="medium">Storage</Text>
              <Text size="sm" tone="muted">
                {usage
                  ? `${formatBytes(usage.usedBytes)} of ${formatBytes(usage.quotaBytes)} used · ${formatBytes(usage.includedBytes)} included with seats`
                  : "Loading usage…"}
              </Text>
            </div>
          </article>
          {usage ? (
            <article {...sx([app.settingsRow, app.settingsRowBorder])}>
              <div {...sx(app.rowBody)}>
                <Progress value={storagePercent}>
                  <ProgressLabel>Workspace storage</ProgressLabel>
                  <ProgressValue />
                  <ProgressTrack>
                    <ProgressIndicator />
                  </ProgressTrack>
                </Progress>
              </div>
            </article>
          ) : null}
        </Card>
      </section>

      <section {...sx(app.settingsSection)}>
        <div {...sx(app.settingsIntro)}>
          <Text weight="medium">Plans</Text>
          <Text size="sm" tone="muted">
            New workspaces start on Starter. Storage grows with accepted members and does not shrink when someone leaves.
          </Text>
        </div>
        <Card size="flush">
          {workspacePlanCatalog.map((plan, index) => {
            const current = plan.id === currentPlanID;
            return (
              <article key={plan.id} {...sx([app.settingsRow, index > 0 && app.settingsRowBorder])}>
                <div {...sx(app.rowBody)}>
                  <Text weight="medium">{plan.name}</Text>
                  <Text size="sm" tone="muted">
                    {formatBytes(plan.bytesPerSeat)} per seat · {plan.maxMembers} members · {formatBytes(plan.maxBytes)} cap
                  </Text>
                </div>
                {current ? <Badge variant="secondary" size="xs">Current</Badge> : null}
              </article>
            );
          })}
        </Card>
      </section>
    </div>
  );
}
