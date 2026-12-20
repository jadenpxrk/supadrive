import { App } from "aws-cdk-lib";

import { SupadriveStagingStack } from "../lib/supadrive-staging-stack.js";
import { SupadriveWindowsBenchStack } from "../lib/supadrive-windows-bench-stack.js";

const app = new App();
const domainName = app.node.tryGetContext("domainName") ?? "api.staging.supadrive.app";
const allowLegacyStorageUploads = app.node.tryGetContext("allowLegacyStorageUploads") === "true";
const rdsProxyContext = app.node.tryGetContext("rdsProxy");
const multiAzContext = app.node.tryGetContext("multiAz");
const readReplicaCountContext = app.node.tryGetContext("readReplicaCount");
const databaseScaling = {
  ...(rdsProxyContext !== undefined ? { rdsProxy: rdsProxyContext === "true" || rdsProxyContext === true } : {}),
  ...(multiAzContext !== undefined ? { multiAz: multiAzContext === "true" || multiAzContext === true } : {}),
  ...(readReplicaCountContext !== undefined ? { readReplicaCount: Number(readReplicaCountContext) } : {}),
};
const alertEmail = process.env.SUPADRIVE_ALERT_EMAIL?.trim();
if (!alertEmail) {
  throw new Error("SUPADRIVE_ALERT_EMAIL is required");
}
const allowedLoginEmails = (process.env.SUPADRIVE_ALLOWED_LOGIN_EMAILS ?? alertEmail)
  .split(",")
  .map((email) => email.trim())
  .filter(Boolean);

new SupadriveStagingStack(app, "SupadriveStaging", {
  alertEmail,
  allowedLoginEmails,
  domainName,
  allowLegacyStorageUploads,
  databaseScaling,
  terminationProtection: true,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
});

new SupadriveWindowsBenchStack(app, "SupadriveWindowsBench", {
  terminationProtection: true,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
});
