"use client";

import { IconCheck, IconCopy, IconDeviceDesktop, IconTerminal2, IconWorldWww } from "@tabler/icons-react";
import { useState } from "react";

import { ProductDemo } from "@/components/product-demo";
import { cn } from "@/lib/utils";

type PreviewTab = "desktop" | "cli" | "api";

const cliSnippet = `# Share a drive across machines and agents
export SUPADRIVE_API_URL="https://api.supadrive.app"
export SUPADRIVE_KEY="sd_k_..."

supadrive mount --key "$SUPADRIVE_KEY" /mnt/workspace
supadrive branch create agent-1 --from main
supadrive mount --branch agent-1 /mnt/agent-1
supadrive branch land agent-1 --target main --strategy fail

# Or connect an S3 / R2 bucket directly with no server
supadrive mount s3://my-bucket/workspace /mnt/work

# Restore an earlier version of any file
supadrive versions /reports/summary.json
supadrive revert --version 3 /reports/summary.json`;

const apiSnippet = `# Read or write files over HTTP without attaching a local folder
curl -X PUT "https://api.supadrive.app/v1/files/content?path=/reports/summary.json" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @summary.json

curl -X POST "https://api.supadrive.app/v1/branches" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"agent-1","fromBranch":"main"}'

# Connect AI tools over MCP
curl -X POST "https://api.supadrive.app/mcp" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

const tabs: { id: PreviewTab; label: string; icon: typeof IconDeviceDesktop }[] = [
  { id: "desktop", label: "Desktop app", icon: IconDeviceDesktop },
  { id: "cli", label: "CLI & Direct S3", icon: IconTerminal2 },
  { id: "api", label: "Web API & MCP", icon: IconWorldWww },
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
          <CodePanel title="terminal" code={cliSnippet} />
          <div className="border-border bg-muted/40 flex flex-col justify-between gap-4 rounded-lg border p-5 text-sm">
            <div className="flex flex-col gap-2">
              <p className="text-foreground font-medium">Works anywhere</p>
              <p className="text-muted-foreground leading-relaxed">
                Open shared drives as local folders on Linux and macOS, or
                connect straight to an S3 or Cloudflare R2 bucket with no server
                or database. Small files bundle together automatically so
                uploads stay fast.
              </p>
            </div>
            <div className="border-border/70 text-muted-foreground border-t pt-4 text-xs leading-relaxed">
              Commands: mount, unmount, files, upload, branch, key, drive, host,
              remote, versions, revert, status.
            </div>
          </div>
        </div>
      )}

      {activeTab === "api" && (
        <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
          <CodePanel title="http api & mcp" code={apiSnippet} />
          <div className="border-border bg-muted/40 flex flex-col justify-between gap-4 rounded-lg border p-5 text-sm">
            <div className="flex flex-col gap-2">
              <p className="text-foreground font-medium">Works over HTTP too</p>
              <p className="text-muted-foreground leading-relaxed">
                In containers or serverless functions without local folders,
                read and write the exact same files with the HTTP API, the
                TypeScript SDK, or the built-in MCP server.
              </p>
            </div>
            <div className="border-border/70 text-muted-foreground border-t pt-4 text-xs leading-relaxed">
              Supports listing, partial reads and writes, batch edits, file
              locks, live updates, branches, and version history.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
