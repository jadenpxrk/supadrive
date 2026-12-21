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
    title: "Open huge files with zero disk used",
    description:
      "Files appear with their real sizes right away. Supadrive downloads only the parts an app reads, and bundles small files together so cloud uploads stay fast.",
  },
  {
    icon: IconTerminal2,
    title: "Works on laptops, servers, and sandboxes",
    description:
      "Open drives as normal folders on macOS, Linux, and Windows, or connect straight to an S3 or R2 bucket with no server. Also includes a web API, TypeScript SDK, and MCP server.",
  },
  {
    icon: IconGitBranch,
    title: "Instant branches for parallel agents",
    description:
      "Give every agent its own isolated copy of a drive in milliseconds without duplicating files. Preview conflicts and merge finished work back cleanly.",
  },
  {
    icon: IconHistory,
    title: "File history and quick rollback",
    description:
      "Run git, compilers, and editors like a local disk, while keeping per-file version history so you can restore any file to an earlier version anytime.",
  },
  {
    icon: IconKey,
    title: "Scoped keys and live sharing",
    description:
      "Create read-only, read-write, or expiring keys locked to a folder or branch, revoke them to disconnect active machines right away, or share a live folder with a temporary token.",
  },
  {
    icon: IconLock,
    title: "Private encryption and your own bucket",
    description:
      "Bring your own Amazon S3 or Cloudflare R2 bucket with built-in encryption, key rotation, or end-to-end encryption where even the server cannot read file names or contents.",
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
