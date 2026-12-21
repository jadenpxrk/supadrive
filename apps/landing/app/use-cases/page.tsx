import type { Metadata } from "next";
import Link from "next/link";

import Footer from "@/components/sections/footer/default";
import Navbar from "@/components/sections/navbar/default";
import { siteConfig } from "@/config/site";
import { pageContainerClass, pillLinkClass } from "@/lib/layout";

export const metadata: Metadata = {
  title: `Use Cases | ${siteConfig.name}`,
  description:
    "How teams use Supadrive for parallel AI agents, CI builds, large media projects, datasets, and encrypted S3 or R2 storage.",
  alternates: {
    canonical: "/use-cases",
  },
};

const useCases = [
  {
    id: "agents",
    label: "AI agents and sandboxes",
    title: "Give every agent its own branch, or connect straight to a bucket.",
    description:
      "Run parallel agents against a shared codebase without copying gigabytes to each box. Use team mode for live updates, file locks, and MCP tools, or point sandboxes directly at an S3 or R2 bucket with no database.",
    bullets: [
      "Instant isolated branches with conflict checks before merging back",
      "Expiring, revocable keys locked to one drive or branch",
      "HTTP API, TypeScript SDK, and MCP server for containers without local folders",
      "Direct s3:// bucket mode for fast, low-cost cloud runners",
    ],
    snippetTitle: "agent workflow",
    snippet: `# Team mode with an isolated branch and expiring key
supadrive key create --name agent-42 --access write --branch agent-42 --expires-in 3600
supadrive branch create agent-42 --from main
supadrive mount --key "$AGENT_42_KEY" --branch agent-42 /mnt/work
supadrive branch land agent-42 --target main --strategy fail

# Direct bucket mode with no server or database
supadrive mount s3://my-bucket/agent-42 /mnt/work`,
  },
  {
    id: "ci",
    label: "Builds and CI runners",
    title: "Shared build caches that act like local disk.",
    description:
      "Open shared dependencies and build caches on Linux CI runners instead of packing and unpacking giant archives on every job. Small writes batch together automatically so builds stay quick.",
    bullets: [
      "Single standalone binary for Linux servers and CI runners",
      "Local caching and batched uploads cut down cloud round trips",
      "Large build artifacts transfer straight to S3 or R2",
      "Reproducible compile benchmark included in the repo",
    ],
    snippetTitle: "ci runner",
    snippet: `supadrive mount --key "$CI_KEY" --cache-dir /tmp/sd-cache /mnt/cache
./runtime/bench/compile-bench.sh /mnt/cache 20
supadrive unmount /mnt/cache`,
  },
  {
    id: "media",
    label: "Video, 3D, and design",
    title: "Edit massive projects without filling your laptop.",
    description:
      "Open 4K footage, 3D scenes, and design libraries right in Finder on macOS. Only the slices your app reads are downloaded on demand, and you can pin active folders offline.",
    bullets: [
      "Shows up natively in Finder on macOS with zero disk used upfront",
      "Streams only the portions of large files an app actually opens",
      "Pin folders offline from the desktop app",
      "Share the exact same folder with Linux render machines",
    ],
    snippetTitle: "macos folder path",
    snippet: `/Volumes/Media/
  renders/
  audio-stems/
  A004_Raw_4K.mov`,
  },
  {
    id: "datasets",
    label: "Datasets and batch jobs",
    title: "Share huge datasets across workers without copying them first.",
    description:
      "Open a dataset read-only across worker machines so each job reads only the slices it needs. Write outputs to a separate branch and merge them once the run passes.",
    bullets: [
      "Read-only folders and keys protect source datasets",
      "Partial reads skip downloading whole archives upfront",
      "Resumable uploads handle large output files cleanly",
      "No leftover copies filling worker disks",
    ],
    snippetTitle: "read-only worker",
    snippet: `supadrive mount --key "$READ_ONLY_KEY" --read-only /mnt/datasets
supadrive status --json`,
  },
  {
    id: "security",
    label: "Privacy and your own bucket",
    title: "End-to-end encryption on storage you control.",
    description:
      "Keep all of your files in your own Amazon S3 or Cloudflare R2 bucket. Turn on managed encryption with live key rotation, or enable end-to-end encryption so even the server cannot read file names or contents.",
    bullets: [
      "Managed encryption with optional AWS KMS and live key rotation",
      "End-to-end encryption with multi-device approval and recovery",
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
        <section className="pt-14 pb-12 sm:pt-20 sm:pb-16">
          <div className={pageContainerClass}>
            <div className="flex max-w-2xl flex-col gap-4">
              <h1 className="text-[32px] leading-[1.1] font-medium tracking-[-0.03em] text-foreground sm:text-[42px]">
                From parallel AI agents to 4K video teams.
              </h1>
              <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty sm:text-[16px]">
                One shared drive for every workflow where copying gigabytes to
                every machine slows everything down.
              </p>
              <div className="flex flex-wrap gap-2 pt-2">
                {useCases.map((uc) => (
                  <a
                    key={uc.id}
                    href={`#${uc.id}`}
                    className="rounded-full bg-muted px-3.5 py-1.5 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-200 hover:text-foreground"
                  >
                    {uc.label}
                  </a>
                ))}
              </div>
            </div>
          </div>
        </section>

        <div className={`${pageContainerClass} divide-y divide-black/8`}>
          {useCases.map((uc) => (
            <section key={uc.id} id={uc.id} className="scroll-mt-20 py-16 sm:py-20">
              <div className="grid gap-10 lg:grid-cols-[1fr_1.05fr] lg:items-start">
                <div className="flex flex-col gap-3">
                  <span className="text-xs font-medium text-neutral-400">
                    {uc.label}
                  </span>
                  <h2 className="text-[24px] leading-[1.2] font-medium tracking-[-0.02em] text-foreground sm:text-[28px]">
                    {uc.title}
                  </h2>
                  <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty">
                    {uc.description}
                  </p>
                  <ul className="mt-2 flex flex-col gap-2 text-[14px] text-neutral-600">
                    {uc.bullets.map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5">
                        <span className="mt-2 size-1 shrink-0 rounded-full bg-neutral-400" />
                        <span className="leading-relaxed">{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="overflow-hidden rounded-2xl bg-[#12131a] text-[#e6e8f2] shadow-[0_18px_40px_-14px_rgba(15,23,42,0.28)]">
                  <div className="border-b border-white/8 px-4 py-2.5 font-mono text-xs text-white/55">
                    {uc.snippetTitle}
                  </div>
                  <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[1.7]">
                    <code>{uc.snippet}</code>
                  </pre>
                </div>
              </div>
            </section>
          ))}
        </div>

        <section className="py-16 sm:py-24">
          <div className={pageContainerClass}>
            <div className="flex flex-col items-start justify-between gap-6 rounded-2xl bg-muted p-8 sm:flex-row sm:items-center sm:p-10">
              <div className="flex flex-col gap-1">
                <h2 className="text-xl font-medium text-foreground">
                  See how it is built
                </h2>
                <p className="text-sm text-muted-foreground">
                  Inspect every layer of the open-source repo and verified
                  platform support.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <Link
                  href="/about"
                  className={pillLinkClass}
                >
                  About Supadrive
                </Link>
                <a
                  href={siteConfig.links.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-medium text-neutral-600 transition-colors hover:text-foreground"
                >
                  View on GitHub &rarr;
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
