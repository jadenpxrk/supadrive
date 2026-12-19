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
    name: "Control plane",
    path: "apps/api",
    stack: "TypeScript, Hono, Postgres",
    summary:
      "Serves the HTTPS Files API, branch and version endpoints, scoped access keys, short-lived storage grants, envelope encryption helpers, and BYO bucket configuration. Refcounted content-addressed blob metadata lives in Postgres.",
  },
  {
    name: "Filesystem runtime",
    path: "runtime",
    stack: "Go 1.25, go-fuse/v2, AWS SDK v2",
    summary:
      "Implements the standalone pure-Go Linux FUSE CLI (mount, unmount, status, branch, key, versions, revert), the POSIX metadata/writeback caching engine with batched small-file uploads, direct S3-compatible transfers, and the supadrive-bench harness.",
  },
  {
    name: "macOS native mount",
    path: "apps/macos",
    stack: "Apple FSKit (macOS 26+)",
    summary:
      "Mounts filespaces natively at /Volumes/<filespace-name> so Finder and desktop apps open and stream cloud files with 0 bytes on disk until read or pinned.",
  },
  {
    name: "Desktop app",
    path: "apps/desktop",
    stack: "Electron, React, StyleX",
    summary:
      "Manages workspaces, filespaces, sign-in, offline pinning, uploads, search, and native folder connections using the shared @supadrive/ui design system.",
  },
];

const platforms = [
  {
    platform: "Linux FUSE CLI",
    mechanism: "Pure-Go go-fuse/v2 (no cgo)",
    status: "Supported",
    notes: "Headless servers, AI agent sandboxes, and CI runners. Full CLI for mounts, branches, keys, versions, and revert.",
  },
  {
    platform: "macOS 26+",
    mechanism: "Apple FSKit extension + Electron app",
    status: "Supported",
    notes: "Native mount at /Volumes/<filespace-name> with on-demand streaming and offline pinning.",
  },
  {
    platform: "HTTPS Files API",
    mechanism: "REST over TLS with scoped bearer keys",
    status: "Supported",
    notes: "Works in any environment without FUSE, including restricted pods and serverless workers.",
  },
  {
    platform: "Windows",
    mechanism: "WinFsp via cgofuse",
    status: "Experimental",
    notes: "Runtime work is in progress and unverified for production use until validated on Windows hardware.",
  },
  {
    platform: "iOS / Android",
    mechanism: "Mobile clients",
    status: "Experimental",
    notes: "Not yet part of the verified release matrix.",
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
                Supadrive separates metadata coordination from bulk file
                transfers so object storage handles capacity and durability
                while local clients deliver familiar POSIX semantics.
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
