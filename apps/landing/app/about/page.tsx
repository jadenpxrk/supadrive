import type { Metadata } from "next";
import Link from "next/link";

import Footer from "@/components/sections/footer/default";
import Navbar from "@/components/sections/navbar/default";
import { siteConfig } from "@/config/site";
import { pageContainerClass, pillLinkClass } from "@/lib/layout";

export const metadata: Metadata = {
  title: `About | ${siteConfig.name}`,
  description: "How Supadrive is built and which platforms are verified today.",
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
      "Accounts, shared drives, live updates, file locks, branches, version history, scoped keys, encryption, and the built-in MCP server. Scales with connection pooling and read replicas.",
  },
  {
    name: "Local drive engine and CLI",
    path: "runtime",
    stack: "Go 1.25",
    summary:
      "Powers local cloud folders on Linux and macOS, the CLI and terminal UI, direct S3/R2 connections with no server or database, small-file bundling, local caching, and benchmarks.",
  },
  {
    name: "macOS Finder integration",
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
      "Visual app for managing drives, branches, offline pinning, uploads, and search, plus a lightweight TypeScript SDK for reading and writing files from code.",
  },
];

const platforms = [
  {
    platform: "Linux",
    mechanism: "Standalone Go CLI and terminal UI",
    status: "Supported",
    notes: "Built for servers, cloud sandboxes, and CI runners. Works in team mode or directly against an S3 or R2 bucket.",
  },
  {
    platform: "macOS",
    mechanism: "Desktop app, native Finder drive, and CLI",
    status: "Supported",
    notes: "Appears under /Volumes/<drive-name> with on-demand streaming and offline pinning.",
  },
  {
    platform: "HTTP API, SDK, and MCP",
    mechanism: "HTTPS API, TypeScript SDK, and MCP server",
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
        <section className="pt-14 pb-12 sm:pt-20 sm:pb-16">
          <div className={pageContainerClass}>
            <div className="flex max-w-2xl flex-col gap-4">
              <h1 className="text-[32px] leading-[1.1] font-medium tracking-[-0.03em] text-foreground sm:text-[42px]">
                Open-source cloud drives built on S3 and Cloudflare R2.
              </h1>
              <p className="text-[15px] leading-[1.6] text-muted-foreground text-pretty sm:text-[16px]">
                Supadrive keeps bulk file storage in your own object storage
                while making shared drives feel like normal folders on every
                machine.
              </p>
              <div className="flex flex-wrap items-center gap-4 pt-2">
                <a
                  href={siteConfig.links.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={pillLinkClass}
                >
                  View on GitHub
                </a>
                <Link
                  href="/#benchmarks"
                  className="text-sm font-medium text-neutral-600 transition-colors hover:text-foreground"
                >
                  Run the benchmarks &rarr;
                </Link>
              </div>
            </div>
          </div>
        </section>

        <section className="py-14 sm:py-20">
          <div className={pageContainerClass}>
            <div className="mb-8 flex max-w-xl flex-col gap-2">
              <h2 className="text-[24px] font-medium tracking-[-0.02em] text-foreground sm:text-[28px]">
                What is in the repo
              </h2>
              <p className="text-[14px] leading-[1.6] text-muted-foreground text-pretty">
                Every part of Supadrive lives in one monorepo so you can build,
                test, and benchmark it yourself.
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              {layers.map((layer) => (
                <div
                  key={layer.name}
                  className="flex flex-col gap-2.5 rounded-2xl bg-muted p-7"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-[15px] font-medium text-foreground">
                      {layer.name}
                    </h3>
                    <code className="rounded-md bg-white px-2 py-0.5 font-mono text-xs text-neutral-600">
                      {layer.path}
                    </code>
                  </div>
                  <p className="font-mono text-xs text-neutral-400">
                    {layer.stack}
                  </p>
                  <p className="text-[14px] leading-[1.6] text-muted-foreground text-pretty">
                    {layer.summary}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="platforms" className="scroll-mt-20 py-14 sm:py-20">
          <div className={pageContainerClass}>
            <div className="mb-8 flex max-w-xl flex-col gap-2">
              <h2 className="text-[24px] font-medium tracking-[-0.02em] text-foreground sm:text-[28px]">
                Platform status
              </h2>
              <p className="text-[14px] leading-[1.6] text-muted-foreground text-pretty">
                Platforms are only marked supported once tested on the target
                operating system.
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead className="border-b border-black/10">
                  <tr>
                    <th className="py-3 pr-5 font-medium text-foreground">
                      Platform
                    </th>
                    <th className="px-5 py-3 font-medium text-foreground">
                      How it runs
                    </th>
                    <th className="px-5 py-3 font-medium text-foreground">
                      Status
                    </th>
                    <th className="py-3 pl-5 font-medium text-foreground">
                      Notes
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/8">
                  {platforms.map((row) => {
                    const supported = row.status === "Supported";
                    return (
                      <tr key={row.platform}>
                        <td className="py-4 pr-5 font-medium whitespace-nowrap text-foreground">
                          {row.platform}
                        </td>
                        <td className="px-5 py-4 font-mono text-xs text-muted-foreground">
                          {row.mechanism}
                        </td>
                        <td className="px-5 py-4 whitespace-nowrap">
                          <span
                            className={
                              supported
                                ? "inline-flex items-center rounded-full bg-foreground px-2.5 py-0.5 text-xs font-medium text-background"
                                : "inline-flex items-center rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-neutral-600"
                            }
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="py-4 pl-5 leading-relaxed text-muted-foreground">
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
