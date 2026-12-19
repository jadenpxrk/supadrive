import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SupadriveStagingStack } from "../lib/supadrive-staging-stack.js";

function stagingTemplate(): Template {
  const app = new App();
  const stack = new SupadriveStagingStack(app, "TestSupadriveStaging", {
    alertEmail: "alerts@example.com",
    allowedLoginEmails: ["owner@example.com"],
    domainName: "api.staging.supadrive.app",
    env: {
      account: "111111111111",
      region: "us-east-1",
    },
  });
  return Template.fromStack(stack);
}

function compatibilityTemplate(): Template {
  const app = new App();
  return Template.fromStack(new SupadriveStagingStack(app, "CompatibilityStaging", {
    alertEmail: "alerts@example.com",
    allowedLoginEmails: ["owner@example.com"],
    domainName: "api.staging.supadrive.app",
    allowLegacyStorageUploads: true,
    env: { account: "111111111111", region: "us-east-1" },
  }));
}

function byoTemplate(byoStorageRoleArns: string[]): Template {
  const app = new App();
  return Template.fromStack(new SupadriveStagingStack(app, "ByoStaging", {
    alertEmail: "alerts@example.com",
    allowedLoginEmails: ["owner@example.com"],
    domainName: "api.staging.supadrive.app",
    byoStorageRoleArns,
    env: { account: "111111111111", region: "us-east-1" },
  }));
}

const template = stagingTemplate();

describe("SupadriveStagingStack", () => {
  it("builds current TypeScript before every CDK command", () => {
    const cdkConfig = JSON.parse(
      readFileSync(new URL("../cdk.json", import.meta.url), "utf8"),
    ) as { app: string };

    expect(cdkConfig.app).toBe("pnpm build && node dist/bin/supadrive-infra.js");
  });

  it("runs the API container without build dependencies or root privileges", () => {
    const dockerfile = readFileSync(new URL("../../apps/api/Dockerfile", import.meta.url), "utf8");

    expect(dockerfile).toContain("--prod deploy --legacy /prod/api");
    expect(dockerfile).toContain("FROM node:22-bookworm-slim AS runtime");
    expect(dockerfile).toContain("USER node");
    expect(dockerfile).not.toContain("FROM build AS runtime");
  });

  it("uses one API instance without a load balancer or NAT gateway", () => {
    template.resourceCountIs("AWS::EC2::Instance", 1);
    template.resourceCountIs("AWS::EC2::EIP", 1);
    template.resourceCountIs("AWS::EC2::NatGateway", 0);
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 0);
  });

  it("keeps PostgreSQL private and encrypted", () => {
    template.resourceCountIs("AWS::RDS::DBInstance", 1);
    template.hasResourceProperties("AWS::RDS::DBInstance", {
      DBInstanceClass: "db.t4g.micro",
      PubliclyAccessible: false,
      StorageEncrypted: true,
    });
  });

  it("verifies PostgreSQL TLS with the AWS RDS certificate bundle", () => {
    const renderedTemplate = JSON.stringify(template.toJSON());

    expect(renderedTemplate).toContain(
      "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem",
    );
    expect(renderedTemplate).toContain(
      "sslmode=verify-full&sslrootcert=/opt/supadrive/global-bundle.pem",
    );
    expect(renderedTemplate).toContain(
      "--volume '/opt/supadrive/global-bundle.pem:/opt/supadrive/global-bundle.pem:ro'",
    );
  });

  it("keeps the Amazon Linux curl package while installing runtime dependencies", () => {
    const renderedTemplate = JSON.stringify(template.toJSON());

    expect(renderedTemplate).toContain("dnf install -y amazon-cloudwatch-agent docker jq");
    expect(renderedTemplate).not.toContain("dnf install -y curl docker jq");
  });

  it("ships container logs and alerts on infrastructure and budget risk", () => {
    template.resourceCountIs("AWS::Logs::LogGroup", 1);
    template.resourceCountIs("AWS::CloudWatch::Alarm", 4);
    template.resourceCountIs("AWS::Budgets::Budget", 1);
    template.resourceCountIs("AWS::SNS::Topic", 1);

    const renderedTemplate = JSON.stringify(template.toJSON());
    expect(renderedTemplate).toContain("/var/lib/docker/containers/*/*.log");
    expect(renderedTemplate).toContain("alerts@example.com");
  });

  it("sets transport and response security headers at the public proxy", () => {
    const renderedTemplate = JSON.stringify(template.toJSON());

    expect(renderedTemplate).toContain("Strict-Transport-Security");
    expect(renderedTemplate).toContain("max-age=31536000");
    expect(renderedTemplate).toContain("X-Content-Type-Options");
    expect(renderedTemplate).toContain("Referrer-Policy");
    expect(renderedTemplate).toContain("-Server");
  });

  it("restricts staging sign-in to configured accounts", () => {
    expect(JSON.stringify(template.toJSON())).toContain(
      "SUPADRIVE_ALLOWED_LOGIN_EMAILS=owner@example.com",
    );
  });

  it("defaults legacy storage uploads off and can explicitly enable the compatibility phase", () => {
    expect(JSON.stringify(template.toJSON())).toContain("SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS=false");
    expect(JSON.stringify(compatibilityTemplate().toJSON())).toContain("SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS=true");
  }, 20_000);

  it("loads optional APNs File Provider credentials from the application secret", () => {
    const renderedTemplate = JSON.stringify(template.toJSON());
    expect(renderedTemplate).toContain("SUPADRIVE_APNS_KEY_ID");
    expect(renderedTemplate).toContain("SUPADRIVE_APNS_TEAM_ID");
    expect(renderedTemplate).toContain("SUPADRIVE_APNS_PRIVATE_KEY_BASE64");
    expect(renderedTemplate).toContain("SUPADRIVE_IOS_BUNDLE_ID=app.supadrive.mobile");
  });

  it("does not create AWS object storage for hosted file bytes", () => {
    template.resourceCountIs("AWS::S3::Bucket", 0);
    const renderedTemplate = JSON.stringify(template.toJSON());
    expect(renderedTemplate).toContain("SUPADRIVE_STORAGE_ENDPOINT_URL");
    expect(renderedTemplate).toContain("SUPADRIVE_STORAGE_ACCESS_KEY_ID");
    expect(renderedTemplate).toContain("SUPADRIVE_STORAGE_SECRET_ACCESS_KEY");
    expect(renderedTemplate).toContain("Hosted storage is Cloudflare R2");
    expect(renderedTemplate).not.toContain("StorageBucketName");
  });

  it("creates a retained managed envelope key with rotation enabled", () => {
    template.resourceCountIs("AWS::KMS::Key", 1);
    template.hasResource("AWS::KMS::Key", {
      Properties: {
        Description: "Supadrive staging managed envelope encryption key",
        EnableKeyRotation: true,
      },
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
    });
    template.hasOutput("EnvelopeEncryptionKeyArn", {});
  });

  it("grants the API role envelope key access and wires the key into the API env", () => {
    template.hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: ["kms:GenerateDataKey", "kms:Decrypt", "kms:DescribeKey"],
            Effect: "Allow",
          }),
        ]),
      },
    });
    const renderedTemplate = JSON.stringify(template.toJSON());
    expect(renderedTemplate).toContain("AWS_KMS_KEY_ARN=%s");
    expect(renderedTemplate).toContain("AWS_REGION=%s");
    expect(renderedTemplate).toContain("SUPADRIVE_MASTER_KEY_BASE64=%s");
    expect(renderedTemplate).toContain(".SUPADRIVE_MASTER_KEY_BASE64 // empty");
    expect(renderedTemplate).toContain("/opt/supadrive/master.key");
    expect(renderedTemplate).toContain("chmod 600");
  });

  it("adds scoped sts:AssumeRole only for configured BYO storage roles", () => {
    const actions = Object.values(template.findResources("AWS::IAM::Policy")).flatMap((policy) =>
      (policy.Properties.PolicyDocument.Statement as Array<{ Action: string | string[] }>)
        .flatMap((statement) => statement.Action));
    expect(actions).not.toContain("sts:AssumeRole");

    const roleArn = "arn:aws:iam::222222222222:role/supadrive-byo";
    byoTemplate([roleArn]).hasResourceProperties("AWS::IAM::Policy", {
      PolicyDocument: {
        Statement: Match.arrayWith([
          { Action: "sts:AssumeRole", Effect: "Allow", Resource: roleArn },
        ]),
      },
    });
  }, 20_000);

  it("rejects malformed BYO storage role ARNs", () => {
    expect(() => byoTemplate(["arn:aws:iam::bad:role/x"])).toThrow("Invalid BYO storage role ARN");
    expect(() => byoTemplate(["*"])).toThrow("Invalid BYO storage role ARN");
  }, 20_000);
});
