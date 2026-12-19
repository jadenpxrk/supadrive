import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
  Tags,
  aws_budgets as budgets,
  aws_cloudwatch as cloudwatch,
  aws_cloudwatch_actions as cloudwatchActions,
  aws_ec2 as ec2,
  aws_iam as iam,
  aws_kms as kms,
  aws_logs as logs,
  aws_rds as rds,
  aws_secretsmanager as secretsmanager,
  aws_sns as sns,
  aws_sns_subscriptions as subscriptions,
} from "aws-cdk-lib";
import { DockerImageAsset, Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Construct } from "constructs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type SupadriveStagingStackProps = StackProps & {
  alertEmail: string;
  allowedLoginEmails: string[];
  domainName: string;
  allowLegacyStorageUploads?: boolean;
  byoStorageRoleArns?: string[];
};

const databaseName = "supadrive";
const caddyImage = "caddy:2.11.4-alpine";
const rdsCertificateBundlePath = "/opt/supadrive/global-bundle.pem";
const masterKeyPath = "/opt/supadrive/master.key";
const rdsCertificateBundleUrl = "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem";

export class SupadriveStagingStack extends Stack {
  constructor(scope: Construct, id: string, props: SupadriveStagingStackProps) {
    super(scope, id, props);

    if (!/^[a-z0-9.-]+$/.test(props.domainName)) {
      throw new Error(`Invalid staging domain name: ${props.domainName}`);
    }
    if (!/^\S+@\S+\.\S+$/.test(props.alertEmail)) {
      throw new Error("A valid Supadrive staging alert email is required");
    }
    if (
      props.allowedLoginEmails.length === 0
      || props.allowedLoginEmails.some((email) => !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email))
    ) {
      throw new Error("At least one valid Supadrive staging login email is required");
    }
    const byoStorageRoleArns = props.byoStorageRoleArns ?? [];
    const invalidRoleArn = byoStorageRoleArns.find((arn) => !/^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/.test(arn));
    if (invalidRoleArn !== undefined) {
      throw new Error(`Invalid BYO storage role ARN: ${invalidRoleArn}`);
    }
    const allowedLoginEmails = props.allowedLoginEmails.map((email) => email.toLowerCase()).join(",");

    Tags.of(this).add("Project", "Supadrive");
    Tags.of(this).add("Environment", "staging");

    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.20.0.0/16"),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "public",
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: "database",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    const apiSecurityGroup = new ec2.SecurityGroup(this, "ApiSecurityGroup", {
      vpc,
      description: "Public HTTPS access to the Supadrive staging API",
      allowAllOutbound: true,
    });
    apiSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "Caddy HTTP challenge");
    apiSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "Supadrive staging HTTPS");

    const databaseSecurityGroup = new ec2.SecurityGroup(this, "DatabaseSecurityGroup", {
      vpc,
      description: "PostgreSQL access from the Supadrive staging API only",
      allowAllOutbound: false,
    });
    databaseSecurityGroup.addIngressRule(apiSecurityGroup, ec2.Port.tcp(5432), "Supadrive staging API");

    const database = new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16,
      }),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [databaseSecurityGroup],
      credentials: rds.Credentials.fromGeneratedSecret("supadrive"),
      databaseName,
      instanceType: new ec2.InstanceType("t4g.micro"),
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      multiAz: false,
      publiclyAccessible: false,
      backupRetention: Duration.days(7),
      autoMinorVersionUpgrade: true,
      deletionProtection: false,
      removalPolicy: RemovalPolicy.SNAPSHOT,
    });
    database.secret?.applyRemovalPolicy(RemovalPolicy.RETAIN);

    const applicationSecret = new secretsmanager.Secret(this, "ApplicationSecret", {
      description: "Supadrive staging API session, email, and Cloudflare R2 secrets",
      generateSecretString: {
        secretStringTemplate: JSON.stringify({
          EMAIL_PROVIDER_API_KEY: "replace-before-first-product-test",
        }),
        generateStringKey: "SESSION_SECRET",
        excludePunctuation: true,
        passwordLength: 64,
      },
    });
    applicationSecret.applyRemovalPolicy(RemovalPolicy.RETAIN);

    const envelopeKey = new kms.Key(this, "EnvelopeEncryptionKey", {
      description: "Supadrive staging managed envelope encryption key",
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const apiLogGroup = new logs.LogGroup(this, "ApiLogGroup", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const alarmTopic = new sns.Topic(this, "AlarmTopic", {
      displayName: "Supadrive staging alarms",
    });
    alarmTopic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));

    new budgets.CfnBudget(this, "MonthlyBudget", {
      budget: {
        budgetLimit: { amount: 100, unit: "USD" },
        budgetName: "SupadriveAWSMonthly",
        budgetType: "COST",
        timeUnit: "MONTHLY",
      },
      notificationsWithSubscribers: [
        {
          notification: {
            comparisonOperator: "GREATER_THAN",
            notificationType: "FORECASTED",
            threshold: 80,
            thresholdType: "PERCENTAGE",
          },
          subscribers: [{ address: props.alertEmail, subscriptionType: "EMAIL" }],
        },
        {
          notification: {
            comparisonOperator: "GREATER_THAN",
            notificationType: "ACTUAL",
            threshold: 100,
            thresholdType: "PERCENTAGE",
          },
          subscribers: [{ address: props.alertEmail, subscriptionType: "EMAIL" }],
        },
      ],
    });

    const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
    const repositoryRoot = path.resolve(
      moduleDirectory,
      path.basename(path.dirname(moduleDirectory)) === "dist" ? "../../.." : "../..",
    );
    const apiImage = new DockerImageAsset(this, "ApiImage", {
      directory: repositoryRoot,
      exclude: [
        ".git/**",
        ".pnpm-store/**",
        "apps/desktop/**",
        "apps/landing/**",
        "build/**",
        "**/build/**",
        "dist/**",
        "**/dist/**",
        "docs/**",
        "apps/macos/**",
        "infra/**",
        "node_modules/**",
        "**/node_modules/**",
        "opencode/**",
        "runtime/**",
        "scripts/**",
        "**/.env",
        "**/.env.*",
        "**/AuthKey_*.p8",
        "**/*.mobileprovision",
        "**/*.provisionprofile",
      ],
      file: "apps/api/Dockerfile",
      platform: Platform.LINUX_AMD64,
    });

    const apiRole = new iam.Role(this, "ApiRole", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore"),
      ],
    });
    apiImage.repository.grantPull(apiRole);
    database.secret?.grantRead(apiRole);
    applicationSecret.grantRead(apiRole);
    apiLogGroup.grantWrite(apiRole);
    envelopeKey.grant(apiRole, "kms:GenerateDataKey", "kms:Decrypt", "kms:DescribeKey");
    if (byoStorageRoleArns.length > 0) {
      apiRole.addToPolicy(new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: byoStorageRoleArns,
      }));
    }

    const apiInstance = new ec2.Instance(this, "ApiInstance", {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      securityGroup: apiSecurityGroup,
      role: apiRole,
      instanceType: new ec2.InstanceType("t3.small"),
      machineImage: ec2.MachineImage.latestAmazonLinux2023(),
      requireImdsv2: true,
      userDataCausesReplacement: true,
      blockDevices: [
        {
          deviceName: "/dev/xvda",
          volume: ec2.BlockDeviceVolume.ebs(20, {
            deleteOnTermination: true,
            encrypted: true,
            volumeType: ec2.EbsDeviceVolumeType.GP3,
          }),
        },
      ],
    });

    const alarmAction = new cloudwatchActions.SnsAction(alarmTopic);
    const statusCheckAlarm = new cloudwatch.Alarm(this, "ApiStatusCheckAlarm", {
      metric: new cloudwatch.Metric({
        namespace: "AWS/EC2",
        metricName: "StatusCheckFailed",
        dimensionsMap: { InstanceId: apiInstance.instanceId },
        period: Duration.minutes(1),
        statistic: "Maximum",
      }),
      threshold: 1,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    statusCheckAlarm.addAlarmAction(alarmAction);
    const apiCpuAlarm = new cloudwatch.Alarm(this, "ApiCpuAlarm", {
      metric: new cloudwatch.Metric({
        namespace: "AWS/EC2",
        metricName: "CPUUtilization",
        dimensionsMap: { InstanceId: apiInstance.instanceId },
        period: Duration.minutes(5),
        statistic: "Average",
      }),
      threshold: 85,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    apiCpuAlarm.addAlarmAction(alarmAction);
    const databaseCpuAlarm = new cloudwatch.Alarm(this, "DatabaseCpuAlarm", {
      metric: database.metricCPUUtilization({ period: Duration.minutes(5) }),
      threshold: 85,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    databaseCpuAlarm.addAlarmAction(alarmAction);
    const databaseStorageAlarm = new cloudwatch.Alarm(this, "DatabaseStorageAlarm", {
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      metric: database.metricFreeStorageSpace({ period: Duration.minutes(5) }),
      threshold: 2 * 1024 * 1024 * 1024,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    databaseStorageAlarm.addAlarmAction(alarmAction);

    const startScript = `#!/usr/bin/env bash
set -euo pipefail

AWS_REGION='${this.region}'
API_IMAGE_URI='${apiImage.imageUri}'
DATABASE_SECRET_ID='${database.secret?.secretArn}'
APPLICATION_SECRET_ID='${applicationSecret.secretArn}'
ENV_FILE='/opt/supadrive/api.env'
KMS_KEY_ARN='${envelopeKey.keyArn}'
MASTER_KEY_FILE='${masterKeyPath}'

database_secret_json="$(aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$DATABASE_SECRET_ID" --query SecretString --output text)"
application_secret_json="$(aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$APPLICATION_SECRET_ID" --query SecretString --output text)"

database_user="$(jq -r '.username | @uri' <<<"$database_secret_json")"
database_password="$(jq -r '.password | @uri' <<<"$database_secret_json")"
database_host="$(jq -r '.host' <<<"$database_secret_json")"
database_port="$(jq -r '.port' <<<"$database_secret_json")"
session_secret="$(jq -r '.SESSION_SECRET' <<<"$application_secret_json")"
email_provider_api_key="$(jq -r '.EMAIL_PROVIDER_API_KEY' <<<"$application_secret_json")"
apns_key_id="$(jq -r '.SUPADRIVE_APNS_KEY_ID // empty' <<<"$application_secret_json")"
apns_team_id="$(jq -r '.SUPADRIVE_APNS_TEAM_ID // empty' <<<"$application_secret_json")"
apns_private_key_base64="$(jq -r '.SUPADRIVE_APNS_PRIVATE_KEY_BASE64 // empty' <<<"$application_secret_json")"
storage_bucket="$(jq -r '.SUPADRIVE_STORAGE_BUCKET // empty' <<<"$application_secret_json")"
storage_region="$(jq -r '.SUPADRIVE_STORAGE_REGION // "auto"' <<<"$application_secret_json")"
storage_endpoint_url="$(jq -r '.SUPADRIVE_STORAGE_ENDPOINT_URL // empty' <<<"$application_secret_json")"
storage_access_key_id="$(jq -r '.SUPADRIVE_STORAGE_ACCESS_KEY_ID // empty' <<<"$application_secret_json")"
storage_secret_access_key="$(jq -r '.SUPADRIVE_STORAGE_SECRET_ACCESS_KEY // empty' <<<"$application_secret_json")"
master_key_base64="$(jq -r '.SUPADRIVE_MASTER_KEY_BASE64 // empty' <<<"$application_secret_json")"
if [[ -z "$master_key_base64" ]]; then
  if [[ ! -s "$MASTER_KEY_FILE" ]]; then
    (umask 077 && head -c 32 /dev/urandom | base64 -w0 > "$MASTER_KEY_FILE")
  fi
  chmod 600 "$MASTER_KEY_FILE"
  master_key_base64="$(cat "$MASTER_KEY_FILE")"
fi
database_url="postgresql://$database_user:$database_password@$database_host:$database_port/${databaseName}?sslmode=verify-full&sslrootcert=${rdsCertificateBundlePath}"

if [[ -z "$storage_bucket" || -z "$storage_endpoint_url" || -z "$storage_access_key_id" || -z "$storage_secret_access_key" ]]; then
  echo "Hosted storage is Cloudflare R2. Set SUPADRIVE_STORAGE_BUCKET, SUPADRIVE_STORAGE_ENDPOINT_URL, SUPADRIVE_STORAGE_ACCESS_KEY_ID, and SUPADRIVE_STORAGE_SECRET_ACCESS_KEY in the application secret." >&2
  exit 1
fi
if [[ "$storage_bucket" == replace-before-first-product-test || "$storage_access_key_id" == replace-before-first-product-test || "$storage_secret_access_key" == replace-before-first-product-test || "$storage_endpoint_url" == *ACCOUNT_ID* ]]; then
  echo "Replace the Cloudflare R2 placeholders in the application secret before starting the API." >&2
  exit 1
fi

umask 077
{
  echo 'NODE_ENV=production'
  echo 'HOST=0.0.0.0'
  echo 'PORT=8080'
  printf 'AWS_REGION=%s\\n' "$AWS_REGION"
  printf 'AWS_KMS_KEY_ARN=%s\\n' "$KMS_KEY_ARN"
  printf 'SUPADRIVE_MASTER_KEY_BASE64=%s\\n' "$master_key_base64"
  printf 'DATABASE_URL=%s\\n' "$database_url"
  printf 'SESSION_SECRET=%s\\n' "$session_secret"
  printf 'EMAIL_PROVIDER_API_KEY=%s\\n' "$email_provider_api_key"
  if [[ -n "$apns_key_id" ]]; then printf 'SUPADRIVE_APNS_KEY_ID=%s\\n' "$apns_key_id"; fi
  if [[ -n "$apns_team_id" ]]; then printf 'SUPADRIVE_APNS_TEAM_ID=%s\\n' "$apns_team_id"; fi
  if [[ -n "$apns_private_key_base64" ]]; then printf 'SUPADRIVE_APNS_PRIVATE_KEY_BASE64=%s\\n' "$apns_private_key_base64"; fi
  echo 'SUPADRIVE_IOS_BUNDLE_ID=app.supadrive.mobile'
  echo 'SUPADRIVE_API_RETURN_LOGIN_CODES=0'
  echo 'SUPADRIVE_ALLOWED_LOGIN_EMAILS=${allowedLoginEmails}'
  echo 'SUPADRIVE_SESSION_TTL_SECONDS=2592000'
  echo 'SUPADRIVE_ALLOW_LEGACY_STORAGE_UPLOADS=${props.allowLegacyStorageUploads === true ? "true" : "false"}'
  echo 'SUPADRIVE_STORAGE_PREFIX=tenants'
  printf 'SUPADRIVE_STORAGE_BUCKET=%s\\n' "$storage_bucket"
  printf 'SUPADRIVE_STORAGE_REGION=%s\\n' "$storage_region"
  printf 'SUPADRIVE_STORAGE_ENDPOINT_URL=%s\\n' "$storage_endpoint_url"
  printf 'SUPADRIVE_STORAGE_ACCESS_KEY_ID=%s\\n' "$storage_access_key_id"
  printf 'SUPADRIVE_STORAGE_SECRET_ACCESS_KEY=%s\\n' "$storage_secret_access_key"
  echo 'SUPADRIVE_EMAIL_PROVIDER=resend'
  echo 'SUPADRIVE_EMAIL_FROM=Supadrive Staging <no-reply@supadrive.app>'
} > "$ENV_FILE"

registry="\${API_IMAGE_URI%%/*}"
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry"
docker pull "$API_IMAGE_URI"
docker logout "$registry"

docker rm -f supadrive-api 2>/dev/null || true
docker run --detach --name supadrive-api --restart unless-stopped --env-file "$ENV_FILE" --publish 127.0.0.1:8080:8080 --volume '${rdsCertificateBundlePath}:${rdsCertificateBundlePath}:ro' "$API_IMAGE_URI"

docker pull '${caddyImage}'
docker rm -f supadrive-caddy 2>/dev/null || true
docker run --detach --name supadrive-caddy --restart unless-stopped --network host --volume /opt/supadrive/Caddyfile:/etc/caddy/Caddyfile:ro --volume supadrive-caddy-data:/data --volume supadrive-caddy-config:/config '${caddyImage}'`;

    const serviceUnit = `[Unit]
Description=Supadrive staging API containers
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/bin/supadrive-start
ExecStop=/usr/bin/docker stop supadrive-caddy supadrive-api

[Install]
WantedBy=multi-user.target`;

    apiInstance.userData.addCommands(
      "set -euo pipefail",
      "dnf install -y amazon-cloudwatch-agent docker jq",
      "systemctl enable --now docker",
      "install -d -m 0750 /opt/supadrive",
      `curl --fail --silent --show-error --location '${rdsCertificateBundleUrl}' --output '${rdsCertificateBundlePath}'`,
      `chmod 0644 '${rdsCertificateBundlePath}'`,
      `cat > /opt/supadrive/Caddyfile <<'CADDYFILE'
${props.domainName} {
  log
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options "nosniff"
    Referrer-Policy "no-referrer"
    -Server
  }
  reverse_proxy 127.0.0.1:8080
}
CADDYFILE`,
      `cat > /opt/supadrive/cloudwatch-agent.json <<'CLOUDWATCH_CONFIG'
{
  "agent": {
    "run_as_user": "root"
  },
  "logs": {
    "logs_collected": {
      "files": {
        "collect_list": [
          {
            "file_path": "/var/lib/docker/containers/*/*.log",
            "log_group_name": "${apiLogGroup.logGroupName}",
            "log_stream_name": "{instance_id}/docker",
            "retention_in_days": 30
          }
        ]
      }
    }
  }
}
CLOUDWATCH_CONFIG`,
      "/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -s -c file:/opt/supadrive/cloudwatch-agent.json",
      "systemctl enable amazon-cloudwatch-agent",
      `cat > /usr/local/bin/supadrive-start <<'START_SCRIPT'
${startScript}
START_SCRIPT`,
      "chmod 0750 /usr/local/bin/supadrive-start",
      `cat > /etc/systemd/system/supadrive.service <<'SERVICE_UNIT'
${serviceUnit}
SERVICE_UNIT`,
      "systemctl daemon-reload",
      "systemctl enable --now supadrive.service",
    );

    const elasticIp = new ec2.CfnEIP(this, "ApiElasticIp", {
      domain: "vpc",
    });
    new ec2.CfnEIPAssociation(this, "ApiElasticIpAssociation", {
      allocationId: elasticIp.attrAllocationId,
      instanceId: apiInstance.instanceId,
    });

    new CfnOutput(this, "ApiDomainName", {
      value: props.domainName,
    });
    new CfnOutput(this, "ApiElasticIpAddress", {
      value: elasticIp.ref,
    });
    new CfnOutput(this, "ApiInstanceId", {
      value: apiInstance.instanceId,
    });
    new CfnOutput(this, "ApplicationSecretName", {
      value: applicationSecret.secretName,
    });
    new CfnOutput(this, "EnvelopeEncryptionKeyArn", {
      value: envelopeKey.keyArn,
    });
    new CfnOutput(this, "ApiLogGroupName", {
      value: apiLogGroup.logGroupName,
    });
  }
}
