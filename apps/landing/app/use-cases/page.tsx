import {
  IconCpu,
  IconDatabase,
  IconMovie,
  IconRobot,
  IconShieldLock,
} from "@tabler/icons-react";
import type { Metadata } from "next";
import Link from "next/link";

import Footer from "@/components/sections/footer/default";
import Navbar from "@/components/sections/navbar/default";
import { Button } from "@/components/ui/button";
import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";

export const metadata: Metadata = {
  title: `Use Cases | ${siteConfig.name}`,
  description:
    "How teams use Supadrive for AI agent fleets, CI builds, large media workflows, batch datasets, and encrypted BYO object storage.",
  alternates: {
    canonical: "/use-cases",
  },
};

const useCases = [
  {
    id: "agents",
    icon: IconRobot,
    label: "AI agent fleets and sandboxes",
    title: "Give every ephemeral agent its own branch.",
    description:
      "Spawn parallel sandboxes against a shared drive without copying gigabytes of context. Each agent gets a copy-on-write branch and a scoped, expiring access key. When a task finishes, land the branch back onto main with conflict checks, or discard it.",
    bullets: [
      "O(1) branch creation over refcounted content-addressed blobs",
      "Read-only or read-write keys locked to a single drive or branch",
      "HTTPS Files API fallback for containers without /dev/fuse",
      "Per-file version history and revert for quick rollback",
    ],
    snippetTitle: "sandbox lifecycle",
    snippet: `supadrive key create --name agent-42 --access write --branch agent-42 --expires-in 3600
supadrive branch create agent-42 --from main
supadrive mount --key "$AGENT_42_KEY" --branch agent-42 /mnt/work
supadrive branch land agent-42 --target main --strategy fail`,
  },
  {
    id: "ci",
    icon: IconCpu,
    label: "Software builds and CI runners",
    title: "Persistent build caches over a POSIX FUSE mount.",
    description:
      "Mount shared toolchains, dependencies, and incremental build artifacts directly on Linux CI runners without custom cache tarballs. Local writeback queues coalesce repeated writes and batch small-file flushes to reduce object storage round trips.",
    bullets: [
      "Pure-Go go-fuse/v2 mount with no cgo build requirements",
      "Metadata caching and write coalescing in the Go POSIX engine",
      "Direct-to-object-storage transfers for large artifacts",
      "Benchmark with runtime/bench/compile-bench.sh on your runner",
    ],
    snippetTitle: "ci runner",
    snippet: `supadrive mount --key "$CI_KEY" --cache-dir /tmp/sd-cache /mnt/cache
./runtime/bench/compile-bench.sh /mnt/cache 20
supadrive unmount /mnt/cache`,
  },
  {
    id: "media",
    icon: IconMovie,
    label: "Large media, 3D, and design workflows",
    title: "Stream large assets with a 0-byte local footprint.",
    description:
      "Open video footage, 3D scenes, and design libraries natively on macOS 26+ through FSKit at /Volumes/<filespace-name>. Only the byte ranges your app requests are fetched on demand, and frequently used files can be pinned for offline access.",
    bullets: [
      "Native Apple FSKit mount under /Volumes/<filespace-name>",
      "On-demand byte-range streaming directly from object storage",
      "Offline pinning managed through the Supadrive desktop app",
      "Shared filespaces stay accessible to Linux render workers",
    ],
    snippetTitle: "macos mount path",
    snippet: `/Volumes/Design Studio/
  renders/
  footage/
  assets/`,
  },
  {
    id: "datasets",
    icon: IconDatabase,
    label: "Datasets and batch processing",
    title: "Share datasets across workers without full-copy staging.",
    description:
      "Mount the same dataset read-only across batch workers so each job reads only the shards and byte ranges it processes. Write outputs to isolated worker branches and land completed artifacts cleanly when the job succeeds.",
    bullets: [
      "Read-only mounts and read-scoped keys protect source data",
      "Byte-range reads avoid downloading entire archives upfront",
      "Multipart prepare/finalize endpoints for large output files",
      "No stale local staging copies left on worker disks",
    ],
    snippetTitle: "read-only worker mount",
    snippet: `supadrive mount --key "$READ_ONLY_KEY" --read-only /mnt/datasets
supadrive status --json`,
  },
  {
    id: "security",
    icon: IconShieldLock,
    label: "Storage and security",
    title: "Envelope encryption and your own object storage bucket.",
    description:
      "Keep ownership of your data by pointing Supadrive at your own Amazon S3 or Cloudflare R2 bucket. Blobs are encrypted with AES-256-GCM envelope encryption using a local master key or optional AWS KMS key wrapping.",
    bullets: [
      "SDE1 AES-256-GCM envelopes with per-blob random IV and auth tag",
      "Optional AWS KMS key wrapping for data encryption keys",
      "Bring-your-own S3-compatible bucket (Amazon S3, Cloudflare R2)",
      "Short-lived storage grants and revocable branch-scoped keys",
    ],
    snippetTitle: "key management",
    snippet: `supadrive key list --json
supadrive key revoke <keyID>`,
  },
];

export default function UseCasesPage() {
  return (
    <div className="bg-background text-foreground relative flex min-h-screen w-full flex-col overflow-x-clip">
      <Navbar />
      <main className="flex-1">
        <section className="border-border border-b">
          <div className={`${pageContainerClass} py-14 sm:py-20`}>
            <div className="flex max-w-3xl flex-col gap-5">
              <p className="text-primary font-mono text-xs uppercase tracking-wider">
                Use Cases
              </p>
              <h1 className="text-3xl leading-tight font-medium tracking-tight text-balance sm:text-4xl">
                One shared filesystem across sandboxes, CI, and desktops.
              </h1>
              <p className="text-muted-foreground text-base leading-relaxed">
                Supadrive brings POSIX mounts, copy-on-write branching, and
                direct S3-compatible transfers to workflows where copying files
                to every machine does not scale.
              </p>
              <div className="flex flex-wrap gap-2 pt-2">
                {useCases.map((uc) => (
                  <a
                    key={uc.id}
                    href={`#${uc.id}`}
                    className="border-border bg-muted/50 text-muted-foreground hover:border-ring hover:text-foreground rounded-md border px-3 py-1.5 text-xs font-medium transition-colors"
                  >
                    {uc.label}
                  </a>
                ))}
              </div>
            </div>
          </div>
        </section>

        <div className="divide-border divide-y">
          {useCases.map((uc) => {
            const Icon = uc.icon;
            return (
              <section
                key={uc.id}
                id={uc.id}
                className="scroll-mt-20"
              >
                <div className={`${pageContainerClass} py-14 sm:py-20`}>
                  <div className="grid gap-10 lg:grid-cols-[1.1fr_1fr] lg:items-start">
                    <div className="flex flex-col gap-4">
                      <div className="flex items-center gap-2.5">
                        <span className="bg-secondary text-secondary-foreground flex size-8 items-center justify-center rounded-md">
                          <Icon className="size-4" />
                        </span>
                        <span className="text-primary font-mono text-xs uppercase tracking-wider">
                          {uc.label}
                        </span>
                      </div>
                      <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance">
                        {uc.title}
                      </h2>
                      <p className="text-muted-foreground text-sm leading-relaxed sm:text-base">
                        {uc.description}
                      </p>
                      <ul className="mt-2 flex flex-col gap-2 text-sm">
                        {uc.bullets.map((bullet) => (
                          <li key={bullet} className="flex items-start gap-2.5">
                            <span className="bg-primary mt-2 size-1.5 shrink-0 rounded-full" />
                            <span className="text-foreground/90 leading-relaxed">
                              {bullet}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="border-border overflow-hidden rounded-lg border bg-[#111322] text-[#E6E8F7] shadow-sm lg:mt-10">
                      <div className="border-b border-white/10 px-4 py-2.5 font-mono text-xs text-white/70">
                        {uc.snippetTitle}
                      </div>
                      <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed">
                        <code>{uc.snippet}</code>
                      </pre>
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
        </div>

        <section className="border-border bg-muted/30 border-t">
          <div className={`${pageContainerClass} flex flex-col items-start justify-between gap-6 py-14 sm:flex-row sm:items-center`}>
            <div className="flex flex-col gap-1.5">
              <h2 className="text-xl font-medium">Explore the architecture</h2>
              <p className="text-muted-foreground text-sm">
                Read how the control plane, Go runtime, and FSKit extension fit
                together.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button asChild>
                <Link href="/about">About Supadrive</Link>
              </Button>
              <Button asChild variant="outline">
                <a
                  href={siteConfig.links.github}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View on GitHub
                </a>
              </Button>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
