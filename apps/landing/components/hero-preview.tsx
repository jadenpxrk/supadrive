"use client";

import { IconCheck, IconCopy, IconDeviceDesktop, IconTerminal2, IconWorldWww } from "@tabler/icons-react";
import { useState } from "react";

import { ProductDemo } from "@/components/product-demo";
import { cn } from "@/lib/utils";

type PreviewTab = "desktop" | "cli" | "api";

const cliSnippet = `export SUPADRIVE_API_URL="https://api.supadrive.app"
export SUPADRIVE_KEY="sk_sd_..."

supadrive mount --key "$SUPADRIVE_KEY" /mnt/workspace

supadrive branch create agent-1 --from main
supadrive mount --branch agent-1 /mnt/agent-1
supadrive branch land agent-1 --target main --strategy fail

supadrive versions /reports/summary.json
supadrive revert --version 3 /reports/summary.json`;

const apiSnippet = `curl -X PUT "https://api.supadrive.app/v1/files/content?path=/reports/summary.json" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @summary.json

curl "https://api.supadrive.app/v1/files/versions?path=/reports/summary.json" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY"

curl -X POST "https://api.supadrive.app/v1/branches" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"agent-1","fromBranch":"main"}'

curl -X POST "https://api.supadrive.app/v1/branches/agent-1/land" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"targetBranch":"main","strategy":"fail"}'`;

const tabs: { id: PreviewTab; label: string; icon: typeof IconDeviceDesktop }[] = [
  { id: "desktop", label: "Desktop app", icon: IconDeviceDesktop },
  { id: "cli", label: "Linux FUSE CLI", icon: IconTerminal2 },
  { id: "api", label: "HTTPS Files API", icon: IconWorldWww },
];

function CodePanel({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="border-border overflow-hidden rounded-lg border bg-[#111322] text-[#E6E8F7] shadow-md">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
        <span className="font-mono text-xs text-white/70">{title}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded border border-white/15 px-2 py-1 text-xs text-white/80 transition-colors hover:bg-white/10 hover:text-white"
        >
          {copied ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function HeroPreview() {
  const [activeTab, setActiveTab] = useState<PreviewTab>("desktop");

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label="Supadrive interface previews"
        className="border-border bg-muted/60 inline-flex w-fit flex-wrap gap-1 rounded-lg border p-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "desktop" && (
        <div id="supadrive-demo">
          <ProductDemo />
        </div>
      )}

      {activeTab === "cli" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <CodePanel title="terminal (linux fuse cli)" code={cliSnippet} />
          <div className="border-border bg-muted/40 flex flex-col justify-between gap-4 rounded-lg border p-5 text-sm">
            <div className="flex flex-col gap-2">
              <p className="text-foreground font-medium">Pure-Go POSIX mount</p>
              <p className="text-muted-foreground leading-relaxed">
                Mounts any drive or branch inside Linux sandboxes and CI runners
                using <code className="text-foreground font-mono text-xs">go-fuse/v2</code>{" "}
                with no cgo dependency. Local writeback queues coalesce edits
                before flushing to object storage.
              </p>
            </div>
            <div className="border-border/70 text-muted-foreground border-t pt-4 text-xs leading-relaxed">
              Commands: mount, unmount, status, branch, key, versions, revert.
            </div>
          </div>
        </div>
      )}

      {activeTab === "api" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <CodePanel title="https files api (curl)" code={apiSnippet} />
          <div className="border-border bg-muted/40 flex flex-col justify-between gap-4 rounded-lg border p-5 text-sm">
            <div className="flex flex-col gap-2">
              <p className="text-foreground font-medium">Works without FUSE</p>
              <p className="text-muted-foreground leading-relaxed">
                For locked-down pods, serverless workers, and agent harnesses
                without <code className="text-foreground font-mono text-xs">/dev/fuse</code>,
                call the HTTPS Files API with the same scoped access key.
              </p>
            </div>
            <div className="border-border/70 text-muted-foreground border-t pt-4 text-xs leading-relaxed">
              Supports tree, stat, byte-range content reads, multipart upload
              prepare/finalize, mkdir, symlink, rename, batch, versions, revert,
              and branch landing.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
