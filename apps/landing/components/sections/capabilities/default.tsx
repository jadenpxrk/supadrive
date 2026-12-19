import {
  IconCloudDownload,
  IconGitBranch,
  IconHistory,
  IconKey,
  IconLock,
  IconTerminal2,
} from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

const capabilities = [
  {
    icon: IconCloudDownload,
    title: "On-demand byte-range streaming",
    description:
      "Mount terabyte-scale drives with 0 bytes on disk. Clients fetch only the byte ranges apps read directly from object storage, keeping local disk free.",
  },
  {
    icon: IconTerminal2,
    title: "Linux FUSE and HTTPS Files API",
    description:
      "Mount with the pure-Go Linux FUSE CLI in sandboxes and CI runners. When FUSE is unavailable, call the HTTPS Files API with the same scoped key.",
  },
  {
    icon: IconGitBranch,
    title: "O(1) copy-on-write branching",
    description:
      "Fork isolated branches per agent over refcounted content-addressed blobs without copying data. Land results back with conflict checking.",
  },
  {
    icon: IconHistory,
    title: "Fine-grained versioning and revert",
    description:
      "Inspect per-file version history from the CLI or HTTP API and revert any path to an earlier version without restoring an entire volume.",
  },
  {
    icon: IconKey,
    title: "Scoped access keys",
    description:
      "Issue read-only or read-write keys scoped to a single drive or branch. Set expiration windows and revoke keys immediately when jobs finish.",
  },
  {
    icon: IconLock,
    title: "Envelope encryption and BYO buckets",
    description:
      "Encrypt blobs with AES-256-GCM envelope encryption using a local master key or optional AWS KMS key wrapping. Bring your own S3 or Cloudflare R2 bucket.",
  },
];

export default function Capabilities() {
  return (
    <section id="product" className="border-border scroll-mt-16 border-t">
      <div className={`${pageContainerClass} py-16 sm:py-24`}>
        <div className="mb-12 flex max-w-2xl flex-col gap-3">
          <p className="text-primary font-mono text-xs uppercase tracking-wider">
            Capabilities
          </p>
          <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance sm:text-3xl">
            Built for shared agent state and heavy files.
          </h2>
          <p className="text-muted-foreground text-sm leading-relaxed sm:text-base">
            One filesystem layer connecting macOS desktops, Linux sandboxes, and
            S3-compatible object storage without fragile sync loops.
          </p>
        </div>

        <div className="border-border grid overflow-hidden rounded-lg border sm:grid-cols-2 lg:grid-cols-3">
          {capabilities.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="border-border bg-background flex flex-col gap-3 border-b p-6 last:border-b-0 sm:odd:border-r lg:border-r lg:[&:nth-child(3n)]:border-r-0 lg:[&:nth-last-child(-n+3)]:border-b-0"
              >
                <div className="bg-secondary text-secondary-foreground flex size-9 items-center justify-center rounded-md">
                  <Icon className="size-4.5" />
                </div>
                <h3 className="text-foreground text-base font-medium">
                  {item.title}
                </h3>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {item.description}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
