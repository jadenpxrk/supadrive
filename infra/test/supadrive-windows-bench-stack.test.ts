import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";

import { SupadriveWindowsBenchStack } from "../lib/supadrive-windows-bench-stack.js";

function benchTemplate(rdpCidr?: string): Template {
  const app = new App();
  return Template.fromStack(new SupadriveWindowsBenchStack(app, "TestSupadriveWindowsBench", {
    rdpCidr,
    windowsAmiId: "ami-0123456789abcdef0",
    env: {
      account: "111111111111",
      region: "us-east-1",
    },
  }));
}

const template = benchTemplate();

describe("SupadriveWindowsBenchStack", () => {
  it("uses a separate public VPC and does not create staging API resources", () => {
    template.hasResourceProperties("AWS::EC2::VPC", {
      CidrBlock: "10.30.0.0/16",
    });
    template.resourceCountIs("AWS::EC2::NatGateway", 0);
    template.resourceCountIs("AWS::RDS::DBInstance", 0);
    template.resourceCountIs("AWS::ElasticLoadBalancingV2::LoadBalancer", 0);
  });

  it("creates one Windows Server host with SSM, encrypted volumes, and no inbound SSH", () => {
    template.resourceCountIs("AWS::EC2::Instance", 1);
    template.hasResourceProperties("AWS::EC2::Instance", {
      InstanceType: "t3.medium",
      ImageId: "ami-0123456789abcdef0",
    });
    const rendered = JSON.stringify(template.toJSON());
    expect(rendered).toContain("AmazonSSMManagedInstanceCore");
    expect(rendered).toContain("/dev/sda1");
    expect(rendered).toContain("/dev/sdf");
    expect(rendered).not.toContain("FromPort\":22");
    expect(rendered).toContain("SupadriveBench");
    expect(rendered).toContain("AWSCLIV2.msi");
    expect(rendered).toContain("WindowsBenchHostLaunchTemplate");
    expect(rendered).not.toContain("\"HostLaunchTemplate\"");
  });

  it("stops the host unless a fresh stop-after lease tag is present", () => {
    template.resourceCountIs("AWS::Lambda::Function", 1);
    template.resourceCountIs("AWS::Events::Rule", 1);
    const rendered = JSON.stringify(template.toJSON());
    expect(rendered).toContain("supadrive:stop-after");
    expect(rendered).toContain("rate(15 minutes)");
    expect(rendered).toContain("ec2.stop_instances");
  });

  it("stores bench artifacts in a private encrypted bucket", () => {
    template.hasResourceProperties("AWS::S3::Bucket", {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: "AES256",
            },
          },
        ],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });
  });

  it("keeps RDP closed unless an operator CIDR is supplied", () => {
    expect(JSON.stringify(template.toJSON())).not.toContain("3389");
    const withRdp = benchTemplate("203.0.113.10/32");
    expect(JSON.stringify(withRdp.toJSON())).toContain("3389");
    expect(JSON.stringify(withRdp.toJSON())).toContain("203.0.113.10/32");
  });
});
