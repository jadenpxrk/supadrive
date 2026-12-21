import { IconFolder, IconGitBranch, IconMovie } from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

function LiveSyncVisual() {
  return (
    <div className="relative flex min-h-[300px] items-center justify-center overflow-hidden rounded-2xl bg-[radial-gradient(circle_at_25%_20%,_#dce3f8_0%,_#e8edf3_45%,_#d6e0e6_100%)] p-6 sm:p-8">
      <div className="grid w-full max-w-[440px] gap-3">
        <div className="rounded-xl bg-white/95 p-4 shadow-[0_14px_36px_-12px_rgba(15,23,42,0.18)] backdrop-blur-sm">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-neutral-300" />
              <span className="size-2 rounded-full bg-neutral-300" />
              <span className="size-2 rounded-full bg-neutral-300" />
              <span className="ml-2 text-xs font-medium text-neutral-700">
                MacBook Pro · /Volumes/Engineering
              </span>
            </div>
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-700">
              Live
            </span>
          </div>
          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between rounded-md bg-neutral-50 px-3 py-2">
              <span className="flex items-center gap-2 font-medium text-neutral-900">
                <IconFolder className="size-3.5 text-[#7B83EB]" />
                monorepo
              </span>
              <span className="font-mono text-neutral-400 tabular-nums">42.8 GB</span>
            </div>
            <div className="flex items-center justify-between rounded-md bg-[#f4f5fe] px-3 py-2">
              <span className="font-mono text-neutral-800">src/planner.ts</span>
              <span className="text-[11px] font-medium text-[#5c64d6]">
                Updated just now
              </span>
            </div>
          </div>
        </div>

        <div className="ml-auto flex w-[88%] flex-col gap-2 rounded-xl bg-[#14161f] p-4 text-white shadow-[0_18px_40px_-14px_rgba(15,23,42,0.35)]">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-mono text-white/60">sandbox-04 · /mnt/work</span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-emerald-300 tabular-nums">
              synced in 11 ms
            </span>
          </div>
          <p className="font-mono text-xs text-white/85">
            &rarr; src/planner.ts (rev 415) ready for agent-2
          </p>
        </div>
      </div>
    </div>
  );
}

function AgentTerminalVisual() {
  return (
    <div className="relative flex min-h-[300px] items-center justify-center overflow-hidden rounded-2xl bg-[radial-gradient(circle_at_80%_20%,_#d9def6_0%,_#d9dfe6_48%,_#c8d1db_100%)] p-6 sm:p-8">
      <div className="w-full max-w-[440px] overflow-hidden rounded-xl bg-[#12131a] text-[#e6e8f2] shadow-[0_20px_50px_-14px_rgba(15,23,42,0.45)] ring-1 ring-white/10">
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-2.5">
          <div className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-2 font-mono text-[11px] text-white/50">
              agent-sandbox
            </span>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-white/50">
            <IconGitBranch className="size-3" />
            agent-42
          </span>
        </div>
        <pre className="overflow-x-auto p-5 font-mono text-[12px] leading-[1.75] text-white/85">
          <code>{`$ supadrive branch create agent-42 --from main
created agent-42 (0 bytes copied)

$ supadrive mount --branch agent-42 /mnt/work
$ cd /mnt/work && go test ./...
ok   supadrive/planner   0.18s

$ supadrive branch land agent-42 --target main
landed 6 changes cleanly`}</code>
        </pre>
      </div>
    </div>
  );
}

function LargeFileVisual() {
  return (
    <div className="relative flex min-h-[300px] items-center justify-center overflow-hidden rounded-2xl bg-[radial-gradient(circle_at_70%_80%,_#f2e5d5_0%,_#ece8e1_50%,_#e5e2dc_100%)] p-6 sm:p-8">
      <div className="w-full max-w-[420px] rounded-xl bg-white/95 p-5 shadow-[0_18px_44px_-14px_rgba(15,23,42,0.18)] backdrop-blur-sm">
        <div className="flex items-center gap-3.5 pb-4">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
            <IconMovie className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              A004_Raw_4K.mov
            </p>
            <p className="text-xs text-muted-foreground">QuickTime Movie · /Volumes/Media</p>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-neutral-100 pt-4 text-xs">
          <div className="flex items-center justify-between gap-4">
            <span className="text-neutral-400">Size</span>
            <span className="font-medium text-neutral-900 tabular-nums">
              48.6 GB (0 bytes on disk)
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-neutral-400">Storage</span>
            <span className="text-neutral-700">Streaming on demand from R2</span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-neutral-400">Offline pin</span>
            <span className="text-neutral-700">Optional per folder</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const storageTiles = [
  {
    title: "End-to-end encrypted",
    description:
      "Encrypt file names and contents on your device so even the server cannot read them, or use managed encryption with live key rotation.",
  },
  {
    title: "No server in between",
    description:
      "Connect cloud sandboxes straight to your S3 or Cloudflare R2 bucket with no database to manage, or turn on team mode for live sync and MCP.",
  },
  {
    title: "Scoped, expiring keys",
    description:
      "Lock each agent or teammate to one drive or branch, set an expiration time, and revoke keys to disconnect active machines right away.",
  },
];

export default function Capabilities() {
  return (
    <section id="product" className="scroll-mt-16">
      <div className={`${pageContainerClass} flex flex-col gap-24 py-12 sm:gap-32 sm:py-20`}>
        <div className="grid items-center gap-10 md:grid-cols-[0.85fr_1.15fr] md:gap-14">
          <div className="flex flex-col gap-3">
            <h2 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-foreground sm:text-[34px]">
              Multiple readers and writers on one live folder
            </h2>
            <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty">
              People and agents hand off files inside the same drive. Changes
              reach every laptop, server, and cloud sandbox in milliseconds,
              with file locks so writers do not step on each other.
            </p>
          </div>
          <LiveSyncVisual />
        </div>

        <div className="grid items-center gap-10 md:grid-cols-[1.15fr_0.85fr] md:gap-14">
          <div className="order-2 md:order-1">
            <AgentTerminalVisual />
          </div>
          <div className="order-1 flex flex-col gap-3 md:order-2">
            <h2 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-foreground sm:text-[34px]">
              Built for real agent workloads
            </h2>
            <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty">
              Fork a branch for each agent in milliseconds without copying
              gigabytes. Run git, package installs, and compilers at near-local
              speed, preview conflicts, and merge finished work back to main.
            </p>
          </div>
        </div>

        <div className="grid items-center gap-10 md:grid-cols-[0.85fr_1.15fr] md:gap-14">
          <div className="flex flex-col gap-3">
            <h2 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-foreground sm:text-[34px]">
              Stream large files on demand
            </h2>
            <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty">
              4K footage, 3D scenes, model weights, and huge datasets open
              right away in Finder or your terminal without filling your disk.
              Pin active folders offline whenever you need local copies.
            </p>
          </div>
          <LargeFileVisual />
        </div>

        <div className="flex flex-col gap-4 pt-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="overflow-hidden rounded-2xl bg-[radial-gradient(circle_at_top_left,_#e3e6f8_0%,_#eef0f5_55%,_#e6eaef_100%)] p-4 sm:p-5">
              <div className="flex h-full flex-col justify-between rounded-xl bg-white/95 p-6 sm:p-8">
                <div className="flex flex-col gap-3">
                  <h2 className="text-[26px] leading-[1.15] font-medium tracking-[-0.025em] text-foreground sm:text-[30px]">
                    Backed by your own cloud bucket
                  </h2>
                  <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty">
                    Every file lives in Amazon S3 or Cloudflare R2. Machines
                    open the drive, finish their work, and shut down without
                    losing anything.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col items-center justify-center rounded-2xl bg-muted p-8 text-center sm:p-12">
              <p className="font-mono text-[42px] leading-[1.05] font-medium tracking-[-0.04em] text-foreground tabular-nums sm:text-[52px]">
                0 bytes
              </p>
              <p className="mt-3 max-w-[28ch] text-sm text-muted-foreground">
                Local disk used upfront until an app reads or pins a file
              </p>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {storageTiles.map((tile) => (
              <div
                key={tile.title}
                className="flex flex-col gap-2 rounded-2xl bg-muted p-7"
              >
                <h3 className="text-[15px] font-medium text-foreground">
                  {tile.title}
                </h3>
                <p className="text-[14px] leading-[1.6] text-muted-foreground text-pretty">
                  {tile.description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
