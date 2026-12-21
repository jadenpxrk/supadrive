import Link from "next/link";

import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";

import Supadrive from "../../logos/supadrive";

const productLinks = [
  { href: "/#product", label: "Capabilities" },
  { href: "/#architecture", label: "Architecture" },
  { href: "/use-cases", label: "Use Cases" },
  { href: "/#faq", label: "FAQ" },
];

const resourceLinks = [
  { href: "/about", label: "About" },
  { href: "/about#platforms", label: "Platform status" },
  { href: "/#benchmarks", label: "Benchmarks" },
];

export default function Footer() {
  return (
    <footer className="border-border bg-muted/40 border-t">
      <div className={`${pageContainerClass} py-12 sm:py-16`}>
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-3 sm:col-span-2 lg:col-span-1">
            <Link
              href="/"
              className="flex w-fit items-center gap-2 text-base font-medium"
            >
              <Supadrive className="h-5 w-auto" />
              {siteConfig.name}
            </Link>
            <p className="text-muted-foreground max-w-xs text-sm leading-relaxed">
              Cloud storage as a shared local folder for macOS, Linux, Windows,
              and AI agents.
            </p>
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-foreground text-sm font-medium">Product</p>
            <ul className="flex flex-col gap-2">
              {productLinks.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-muted-foreground hover:text-foreground text-sm transition-colors"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-foreground text-sm font-medium">Resources</p>
            <ul className="flex flex-col gap-2">
              {resourceLinks.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-muted-foreground hover:text-foreground text-sm transition-colors"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-foreground text-sm font-medium">Source</p>
            <ul className="flex flex-col gap-2">
              <li>
                <a
                  href={siteConfig.links.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-foreground text-sm transition-colors"
                >
                  GitHub
                </a>
              </li>
              <li>
                <a
                  href={`${siteConfig.links.github}/tree/main/runtime/cmd/supadrive-bench`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-foreground text-sm transition-colors"
                >
                  Benchmark harness
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="border-border/70 text-muted-foreground mt-10 flex flex-col justify-between gap-2 border-t pt-6 text-xs sm:flex-row">
          <p>{siteConfig.name}. Open-source cloud storage as a shared local folder.</p>
          <p>Works on macOS, Linux, and Windows, plus a web API, SDK, and MCP server.</p>
        </div>
      </div>
    </footer>
  );
}
