import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
  Tags,
  aws_ec2 as ec2,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_lambda as lambda,
  aws_s3 as s3,
} from "aws-cdk-lib";
import { Construct } from "constructs";

export type SupadriveWindowsBenchStackProps = StackProps & {
  rdpCidr?: string;
  windowsAmiId?: string;
};

export class SupadriveWindowsBenchStack extends Stack {
  constructor(scope: Construct, id: string, props: SupadriveWindowsBenchStackProps = {}) {
    super(scope, id, props);

    Tags.of(this).add("Project", "Supadrive");
    Tags.of(this).add("Environment", "windows-bench");

    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.30.0.0/16"),
      maxAzs: 1,
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "public",
          subnetType: ec2.SubnetType.PUBLIC,
        },
      ],
    });

    const securityGroup = new ec2.SecurityGroup(this, "InstanceSecurityGroup", {
      vpc,
      description: "Supadrive Windows staging bench host",
      allowAllOutbound: true,
    });
    const rdpCidr = props.rdpCidr ?? this.node.tryGetContext("windowsBenchRdpCidr");
    if (typeof rdpCidr === "string" && rdpCidr.length > 0) {
      securityGroup.addIngressRule(ec2.Peer.ipv4(rdpCidr), ec2.Port.tcp(3389), "Optional operator RDP");
    }

    const bucket = new s3.Bucket(this, "ArtifactBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const machineImage = windowsBenchImage(this, props.windowsAmiId ?? this.node.tryGetContext("windowsBenchAmiId"));
    const userData = ec2.UserData.forWindows();
    userData.addCommands(
      "$ErrorActionPreference = 'Stop'",
      "Start-Process msiexec.exe -Wait -ArgumentList '/i https://awscli.amazonaws.com/AWSCLIV2.msi /qn'",
      "$raw = Get-Disk | Where-Object { $_.PartitionStyle -eq 'RAW' } | Select-Object -First 1",
      "if ($raw) {",
      "  Initialize-Disk -Number $raw.Number -PartitionStyle GPT -Confirm:$false",
      "  New-Partition -DiskNumber $raw.Number -DriveLetter D -UseMaximumSize | Out-Null",
      "  Format-Volume -DriveLetter D -FileSystem NTFS -NewFileSystemLabel SupadriveBench -Confirm:$false | Out-Null",
      "}",
      "New-Item -ItemType Directory -Force -Path 'D:\\SupadriveBench' | Out-Null",
    );

    const instance = new ec2.Instance(this, "WindowsBenchHost", {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T3, ec2.InstanceSize.MEDIUM),
      machineImage,
      securityGroup,
      userData,
      associatePublicIpAddress: true,
      requireImdsv2: true,
      detailedMonitoring: false,
      ssmSessionPermissions: true,
      blockDevices: [
        {
          deviceName: "/dev/sda1",
          volume: ec2.BlockDeviceVolume.ebs(80, {
            encrypted: true,
            volumeType: ec2.EbsDeviceVolumeType.GP3,
          }),
        },
        {
          deviceName: "/dev/sdf",
          volume: ec2.BlockDeviceVolume.ebs(30, {
            encrypted: true,
            volumeType: ec2.EbsDeviceVolumeType.GP3,
          }),
        },
      ],
    });
    instance.applyRemovalPolicy(RemovalPolicy.RETAIN);
    instance.role.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName("AmazonSSMManagedInstanceCore"));
    bucket.grantReadWrite(instance.role);

    const stopAfterTag = "supadrive:stop-after";
    const stopIdle = new lambda.Function(this, "StopIdleHost", {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: "index.handler",
      timeout: Duration.seconds(30),
      environment: {
        INSTANCE_ID: instance.instanceId,
        STOP_AFTER_TAG: stopAfterTag,
      },
      code: lambda.Code.fromInline(
        [
          "import boto3, os, time",
          "INSTANCE_ID = os.environ['INSTANCE_ID']",
          "TAG = os.environ['STOP_AFTER_TAG']",
          "def handler(event, context):",
          "    ec2 = boto3.client('ec2')",
          "    inst = ec2.describe_instances(InstanceIds=[INSTANCE_ID])['Reservations'][0]['Instances'][0]",
          "    state = inst['State']['Name']",
          "    if state != 'running':",
          "        return {'skipped': state}",
          "    tags = {t['Key']: t['Value'] for t in inst.get('Tags') or []}",
          "    try:",
          "        until = int(tags.get(TAG, '0'))",
          "    except ValueError:",
          "        until = 0",
          "    now = int(time.time())",
          "    if until > now:",
          "        return {'ok': True, 'until': until}",
          "    ec2.stop_instances(InstanceIds=[INSTANCE_ID])",
          "    return {'stopped': True, 'reason': 'missing-or-expired-stop-after', 'until': until, 'now': now}",
        ].join("\n"),
      ),
    });
    stopIdle.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ec2:DescribeInstances"],
        resources: ["*"],
      }),
    );
    stopIdle.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ec2:StopInstances"],
        resources: [
          Stack.of(this).formatArn({
            service: "ec2",
            resource: "instance",
            resourceName: instance.instanceId,
          }),
        ],
      }),
    );
    new events.Rule(this, "StopIdleHostSchedule", {
      schedule: events.Schedule.rate(Duration.minutes(15)),
      targets: [new targets.LambdaFunction(stopIdle)],
    });

    new CfnOutput(this, "InstanceId", { value: instance.instanceId });
    new CfnOutput(this, "ArtifactBucketName", { value: bucket.bucketName });
    new CfnOutput(this, "VpcId", { value: vpc.vpcId });
    new CfnOutput(this, "PublicIp", { value: instance.instancePublicIp });
  }
}

function windowsBenchImage(scope: Construct, amiId: unknown): ec2.IMachineImage {
  if (typeof amiId === "string" && amiId.length > 0) {
    return ec2.MachineImage.genericWindows({
      [Stack.of(scope).region]: amiId,
    });
  }
  return ec2.MachineImage.latestWindows(ec2.WindowsVersion.WINDOWS_SERVER_2022_ENGLISH_FULL_BASE);
}
