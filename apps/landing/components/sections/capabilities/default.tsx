import {
  IconCloudDownload,
  IconGitBranch,
  IconKey,
  IconLock,
  IconServerOff,
  IconUsers,
} from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

const stories = [
  {
    icon: IconUsers,
    label: "Live collaboration",
    title: "Everyone works on the same live folder.",
    description:
      "People and agents read and write the same drive at the same time. Edits show up on every laptop, server, and cloud sandbox in milliseconds, with file locks so writers do not step on each other.",
  },
  {
    icon: IconCloudDownload,
    label: "On-demand streaming",
    title: "Open terabytes without filling your disk.",
    description:
      "4K footage, 3D scenes, datasets, and giant repos open right away in Finder or your terminal. Only the parts an app reads are fetched locally, and you can pin folders offline when you travel.",
  },
  {
    icon: IconGitBranch,
    label: "Branching and rollback",
    title: "Drives that outlive your sandboxes.",
    description:
      "Fork a branch for each agent without duplicating gigabytes, check for conflicts, and merge finished work back to main. Keep per-file history and restore earlier versions anytime.",
  },
];

const bucketFeatures = [
  {
    icon: IconLock,
    title: "End-to-end encryption",
    description:
      "Encrypt file names and contents on your device so even the server cannot read them, or use managed encryption with live key rotation.",
  },
  {
    icon: IconKey,
    title: "Scoped, expiring keys",
    description:
      "Lock each agent or contractor to one drive or branch, set an expiry, and revoke access to disconnect active machines right away.",
  },
  {
    icon: IconServerOff,
    title: "Direct bucket mode",
    description:
      "Connect cloud sandboxes straight to your own Amazon S3 or Cloudflare R2 bucket with no server or database in between.",
  },
];

export default function Capabilities() {
  return (
    <section id="product" className="border-border scroll-mt-16 border-t">
      <div className={`${pageContainerClass} py-16 sm:py-24`}>
        <div className="divide-border flex flex-col divide-y">
          {stories.map((story) => {
            const Icon = story.icon;
            return (
              <div
                key={story.title}
                className="grid gap-6 py-12 first:pt-0 last:pb-0 md:grid-cols-[240px_1fr] md:items-start"
              >
                <div className="flex items-center gap-2.5">
                  <span className="bg-secondary text-secondary-foreground flex size-8 items-center justify-center rounded-md">
                    <Icon className="size-4" />
                  </span>
                  <span className="text-primary font-mono text-xs uppercase tracking-wider">
                    {story.label}
                  </span>
                </div>
                <div className="flex max-w-2xl flex-col gap-3">
                  <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance sm:text-3xl">
                    {story.title}
                  </h2>
                  <p className="text-muted-foreground text-base leading-relaxed text-pretty">
                    {story.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        <div className="border-border mt-16 border-t pt-16">
          <div className="mb-10 flex max-w-2xl flex-col gap-3">
            <p className="text-primary font-mono text-xs uppercase tracking-wider">
              Storage and security
            </p>
            <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance sm:text-3xl">
              Your own cloud bucket, zero lock-in.
            </h2>
            <p className="text-muted-foreground text-base leading-relaxed text-pretty">
              Every file lives in Amazon S3 or Cloudflare R2. Use the team
              server for live sync, desktop apps, and MCP, or point sandboxes
              directly at your bucket.
            </p>
          </div>

          <div className="border-border grid overflow-hidden rounded-lg border md:grid-cols-3">
            {bucketFeatures.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.title}
                  className="border-border bg-background flex flex-col gap-3 border-b p-6 last:border-b-0 md:border-r md:border-b-0 md:last:border-r-0"
                >
                  <div className="bg-secondary text-secondary-foreground flex size-9 items-center justify-center rounded-md">
                    <Icon className="size-4.5" />
                  </div>
                  <h3 className="text-foreground text-base font-medium">
                    {item.title}
                  </h3>
                  <p className="text-muted-foreground text-sm leading-relaxed text-pretty">
                    {item.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
