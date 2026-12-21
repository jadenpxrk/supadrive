import type { Metadata } from "next";
import Link from "next/link";

import Footer from "@/components/sections/footer/default";
import Navbar from "@/components/sections/navbar/default";
import { Button } from "@/components/ui/button";
import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";

export const metadata: Metadata = {
  title: `About | ${siteConfig.name}`,
  description:
    "Architecture overview, open-source repository details, and verified platform support status for Supadrive.",
  alternates: {
    canonical: "/about",
  },
};

const layers = [
  {
    name: "Server and API",
    path: "apps/api",
    stack: "TypeScript, Hono, PostgreSQL",
    summary:
      "Handles accounts, shared drives, live updates, file locks, branches, version history, scoped keys, encryption, and the built-in MCP server. Scales with connection pooling and read replicas.",
  },
  {
    name: "Filesystem and CLI",
    path: "runtime",
    stack: "Go 1.25",
    summary:
      "Powers local cloud folders on Linux and macOS, the command-line tool and terminal UI, direct S3/R2 connections with no server or database, small-file bundling, local caching, and benchmarks.",
  },
  {
    name: "macOS native integration",
    path: "apps/macos",
    stack: "macOS FSKit and local SMB",
    summary:
      "Shows cloud drives right inside Finder at /Volumes/<drive-name> with zero local disk used until files are opened or pinned offline.",
  },
  {
    name: "Desktop app and SDK",
    path: "apps/desktop, packages/sdk",
    stack: "Electron, React, TypeScript",
    summary:
      "Visual app for managing workspaces, drives, offline pinning, uploads, and search, plus a lightweight TypeScript SDK for reading and writing files from code.",
  },
];

const platforms = [
  {
    platform: "Linux",
    mechanism: "Standalone Go CLI and terminal UI",
    status: "Supported",
    notes: "Built for servers, cloud sandboxes, and CI runners. Works in team mode or directly against an S3/R2 bucket.",
  },
  {
    platform: "macOS",
    mechanism: "Desktop app, native Finder drive, and CLI",
    status: "Supported",
    notes: "Appears under /Volumes/<drive-name> with on-demand file streaming and offline pinning.",
  },
  {
    platform: "Web API, SDK, and MCP",
    mechanism: "HTTP API, TypeScript SDK, and MCP server",
    status: "Supported",
    notes: "Read, write, branch, and manage files from containers, serverless workers, and AI tools without attaching a local folder.",
  },
  {
    platform: "Windows",
    mechanism: "Desktop app and Windows drive",
    status: "CI verified",
    notes: "Automated runtime tests, drive checks, desktop builds, and installer packaging run on Windows CI.",
  },
  {
    platform: "iOS / Android",
    mechanism: "Mobile apps",
    status: "Experimental",
    notes: "Early builds, not yet part of the main release matrix.",
  },
];

export default function AboutPage() {
  return (
    <div className="bg-background text-foreground relative flex min-h-screen w-full flex-col overflow-x-clip">
      <Navbar />
      <main className="flex-1">
        <section className="border-border border-b">
          <div className={`${pageContainerClass} py-14 sm:py-20`}>
            <div className="flex max-w-3xl flex-col gap-5">
              <p className="text-primary font-mono text-xs uppercase tracking-wider">
                About
              </p>
              <h1 className="text-3xl leading-tight font-medium tracking-tight text-balance sm:text-4xl">
                Simple, inspectable infrastructure for cloud-backed filesystems.
              </h1>
              <p className="text-muted-foreground text-base leading-relaxed">
                Supadrive keeps bulk file storage in S3 or Cloudflare R2 while
                making drives feel like normal local folders on every machine.
              </p>
              <div className="flex flex-wrap gap-3 pt-1">
                <Button asChild>
                  <a
                    href={siteConfig.links.github}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open-source repository
                  </a>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/#benchmarks">Run the benchmarks</Link>
                </Button>
              </div>
            </div>
          </div>
        </section>

        <section className="border-border border-b">
          <div className={`${pageContainerClass} py-14 sm:py-20`}>
            <div className="mb-10 flex max-w-2xl flex-col gap-2">
              <h2 className="text-2xl font-medium tracking-tight">
                System architecture
              </h2>
              <p className="text-muted-foreground text-sm leading-relaxed sm:text-base">
                Every layer lives in a single monorepo and can be built, tested,
                and benchmarked independently.
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              {layers.map((layer) => (
                <div
                  key={layer.name}
                  className="border-border bg-background flex flex-col gap-3 rounded-lg border p-6"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-foreground text-base font-medium">
                      {layer.name}
                    </h3>
                    <code className="text-primary bg-secondary rounded px-2 py-0.5 font-mono text-xs">
                      {layer.path}
                    </code>
                  </div>
                  <p className="text-muted-foreground font-mono text-xs">
                    {layer.stack}
                  </p>
                  <p className="text-muted-foreground text-sm leading-relaxed">
                    {layer.summary}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="platforms" className="scroll-mt-20">
          <div className={`${pageContainerClass} py-14 sm:py-20`}>
            <div className="mb-10 flex max-w-2xl flex-col gap-2">
              <h2 className="text-2xl font-medium tracking-tight">
                Verified platform status
              </h2>
              <p className="text-muted-foreground text-sm leading-relaxed sm:text-base">
                We only mark platforms as supported once they are implemented
                and verified on the target operating system.
              </p>
            </div>

            <div className="border-border overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead className="border-border bg-muted/50 border-b">
                  <tr>
                    <th className="text-foreground px-5 py-3 font-medium">
                      Platform
                    </th>
                    <th className="text-foreground px-5 py-3 font-medium">
                      Mechanism
                    </th>
                    <th className="text-foreground px-5 py-3 font-medium">
                      Status
                    </th>
                    <th className="text-foreground px-5 py-3 font-medium">
                      Notes
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-border divide-y">
                  {platforms.map((row) => {
                    const supported = row.status === "Supported";
                    return (
                      <tr key={row.platform} className="bg-background">
                        <td className="text-foreground px-5 py-4 font-medium whitespace-nowrap">
                          {row.platform}
                        </td>
                        <td className="text-muted-foreground px-5 py-4 font-mono text-xs">
                          {row.mechanism}
                        </td>
                        <td className="px-5 py-4 whitespace-nowrap">
                          <span
                            className={
                              supported
                                ? "bg-secondary text-secondary-foreground inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium"
                                : "border-border text-muted-foreground inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium"
                            }
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="text-muted-foreground px-5 py-4 leading-relaxed">
                          {row.notes}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
