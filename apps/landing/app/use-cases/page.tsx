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
    label: "AI agents and cloud sandboxes",
    title: "Give every agent its own branch, or connect a bucket with zero server.",
    description:
      "Spin up parallel agents against a shared codebase without copying gigabytes to each box. Use team mode for live updates, file locks, and MCP tools, or connect sandboxes straight to an S3 or R2 bucket with no database to run.",
    bullets: [
      "Instant isolated branches with conflict checks before merging back",
      "Expiring, revocable keys locked to one drive or branch",
      "Web API, TypeScript SDK, and MCP server for containers without local folders",
      "Direct s3:// bucket mode for fast, low-cost cloud runners",
    ],
    snippetTitle: "agent workflow",
    snippet: `# Team mode with isolated branch and expiring key
supadrive key create --name agent-42 --access write --branch agent-42 --expires-in 3600
supadrive branch create agent-42 --from main
supadrive mount --key "$AGENT_42_KEY" --branch agent-42 /mnt/work
supadrive branch land agent-42 --target main --strategy fail

# Direct bucket mode with no server or database
supadrive mount s3://my-bucket/agent-42 /mnt/work`,
  },
  {
    id: "ci",
    icon: IconCpu,
    label: "Software builds and CI runners",
    title: "Shared build caches that behave like a local disk.",
    description:
      "Use shared dependencies and build caches directly on Linux CI runners instead of packing and unpacking giant cache archives. Small writes batch together automatically so builds stay quick.",
    bullets: [
      "Single standalone binary for Linux servers and CI runners",
      "Local caching and batched uploads cut down cloud round trips",
      "Large build artifacts transfer straight to S3 or R2",
      "Reproducible build benchmark included in the repo",
    ],
    snippetTitle: "ci runner",
    snippet: `supadrive mount --key "$CI_KEY" --cache-dir /tmp/sd-cache /mnt/cache
./runtime/bench/compile-bench.sh /mnt/cache 20
supadrive unmount /mnt/cache`,
  },
  {
    id: "media",
    icon: IconMovie,
    label: "Large media, 3D, and design files",
    title: "Work on massive projects without filling up your laptop.",
    description:
      "Open video footage, 3D scenes, and design libraries right in Finder on macOS. Only the parts your app reads are downloaded on demand, and you can pin active folders for offline work.",
    bullets: [
      "Shows up natively in Finder on macOS with zero disk used upfront",
      "Streams only the portions of large files an app actually opens",
      "Pin folders offline from the desktop app",
      "Share the exact same folder with Linux render machines",
    ],
    snippetTitle: "macos folder path",
    snippet: `/Volumes/Design Studio/
  renders/
  footage/
  assets/`,
  },
  {
    id: "datasets",
    icon: IconDatabase,
    label: "Datasets and batch jobs",
    title: "Share huge datasets across workers without copying them first.",
    description:
      "Open a dataset read-only across worker machines so each job reads only the slices it needs. Save results to a separate branch and merge them once the run passes.",
    bullets: [
      "Read-only folders and keys protect source datasets",
      "Partial reads skip downloading whole archives upfront",
      "Resumable uploads handle large output files cleanly",
      "No leftover copies clogging worker disks",
    ],
    snippetTitle: "read-only worker",
    snippet: `supadrive mount --key "$READ_ONLY_KEY" --read-only /mnt/datasets
supadrive status --json`,
  },
  {
    id: "security",
    icon: IconShieldLock,
    label: "Privacy and your own storage",
    title: "End-to-end encryption on your own cloud bucket.",
    description:
      "Keep full ownership of your files in your own Amazon S3 or Cloudflare R2 bucket. Turn on built-in encryption with key rotation, or enable end-to-end encryption so even the server never sees your file names or contents.",
    bullets: [
      "Built-in encryption with optional AWS KMS and live key rotation",
      "End-to-end encrypted mode with multi-device approval and recovery",
      "Use your own Amazon S3 or Cloudflare R2 bucket",
      "Revoke keys anytime to disconnect active machines immediately",
    ],
    snippetTitle: "encryption & key management",
    snippet: `supadrive drive keys init --recovery-file ./recovery.json
supadrive key list --json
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
                Supadrive brings shared cloud folders, instant branching, and
                direct S3 and R2 streaming to workflows where copying files to
                every machine does not scale.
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
                Read how the server, CLI, desktop app, and direct bucket mode fit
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
