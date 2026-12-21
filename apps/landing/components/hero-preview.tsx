"use client";

import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";

import { ProductDemo } from "@/components/product-demo";
import { cn } from "@/lib/utils";

type PreviewTab = "desktop" | "cli" | "api";

const cliSnippet = `# Open a shared drive on Linux or macOS
supadrive mount --key "$SUPADRIVE_KEY" /mnt/workspace

# Fork an isolated branch per agent in milliseconds
supadrive branch create agent-1 --from main
supadrive mount --branch agent-1 /mnt/agent-1
supadrive branch land agent-1 --target main --strategy fail

# Or connect straight to an S3 or Cloudflare R2 bucket with no server
supadrive mount s3://my-bucket/workspace /mnt/work`;

const apiSnippet = `# Read and write files over HTTP when a container has no local folder
curl -X PUT "https://api.supadrive.app/v1/files/content?path=/reports/summary.json" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @summary.json

# Fork a branch programmatically
curl -X POST "https://api.supadrive.app/v1/branches" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"agent-1","fromBranch":"main"}'

# Connect AI tools over MCP
curl -X POST "https://api.supadrive.app/mcp" \\
  -H "Authorization: Bearer $SUPADRIVE_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;

const pillars: {
  id: PreviewTab;
  title: string;
  description: string;
}[] = [
  {
    id: "desktop",
    title: "Zero disk used",
    description:
      "Open multi-terabyte folders right away. Files stream on demand as your apps read them.",
  },
  {
    id: "cli",
    title: "Built for agents",
    description:
      "Run git, package installs, and compilers on a shared drive or straight against an S3 or R2 bucket.",
  },
  {
    id: "api",
    title: "Branches, API, and MCP",
    description:
      "Fork a folder per agent without copying files, or access the same drive over HTTPS and MCP.",
  },
];

function TerminalShowcase({
  title,
  code,
  caption,
}: {
  title: string;
  code: string;
  caption: string;
}) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="flex min-h-[520px] flex-col justify-center p-4 sm:p-10">
      <div className="mx-auto w-full max-w-3xl overflow-hidden rounded-xl bg-[#12131a] text-[#e6e8f2] shadow-[0_24px_60px_-15px_rgba(0,0,0,0.35)] ring-1 ring-white/10">
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-2 font-mono text-xs text-white/50">{title}</span>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs text-white/65 transition-colors hover:bg-white/10 hover:text-white"
          >
            {copied ? <IconCheck className="size-3.5" /> : <IconCopy className="size-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="overflow-x-auto p-6 font-mono text-[13px] leading-[1.7]">
          <code>{code}</code>
        </pre>
        <div className="border-t border-white/8 bg-white/[0.02] px-6 py-3 text-xs text-white/50">
          {caption}
        </div>
      </div>
    </div>
  );
}

export function HeroPreview() {
  const [activeTab, setActiveTab] = useState<PreviewTab>("desktop");

  return (
    <div className="flex flex-col gap-8">
      <div
        id={`preview-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`preview-tab-${activeTab}`}
        className="overflow-hidden rounded-2xl bg-[radial-gradient(ellipse_at_top_left,_#e6e9fb_0%,_#f2f3f7_48%,_#e8edf4_100%)] p-3 sm:p-5"
      >
        {activeTab === "desktop" && (
          <div id="supadrive-demo">
            <ProductDemo />
          </div>
        )}

        {activeTab === "cli" && (
          <TerminalShowcase
            title="supadrive — linux / macos"
            code={cliSnippet}
            caption="One Go binary for team drives and zero-database direct S3/R2 buckets."
          />
        )}

        {activeTab === "api" && (
          <TerminalShowcase
            title="https api & mcp"
            code={apiSnippet}
            caption="Same files, branches, locks, and scoped keys over HTTPS, TypeScript SDK, or MCP."
          />
        )}
      </div>

      <div
        role="tablist"
        aria-label="Supadrive preview modes"
        className="grid gap-6 sm:grid-cols-3"
      >
        {pillars.map((pillar) => {
          const active = activeTab === pillar.id;
          return (
            <button
              key={pillar.id}
              id={`preview-tab-${pillar.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`preview-panel-${pillar.id}`}
              onClick={() => setActiveTab(pillar.id)}
              className="group flex flex-col gap-2 text-left transition-opacity"
            >
              <div className="h-[1.5px] w-full bg-neutral-200">
                <div
                  className={cn(
                    "h-full bg-foreground transition-all duration-300 ease-out",
                    active ? "w-full" : "w-0 group-hover:w-1/3",
                  )}
                />
              </div>
              <span
                className={cn(
                  "pt-2 text-[14px] font-medium transition-colors",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground group-hover:text-neutral-800",
                )}
              >
                {pillar.title}
              </span>
              <span
                className={cn(
                  "text-[13.5px] leading-[1.55] text-pretty transition-colors",
                  active ? "text-neutral-600" : "text-neutral-400",
                )}
              >
                {pillar.description}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
