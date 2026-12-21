import Link from "next/link";

import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";

import Supadrive from "../../logos/supadrive";

const productLinks = [
  { href: "/#product", label: "Product" },
  { href: "/#benchmarks", label: "Benchmarks" },
  { href: "/use-cases", label: "Use Cases" },
  { href: "/#faq", label: "FAQ" },
];

const resourceLinks = [
  { href: "/about", label: "About" },
  { href: "/about#platforms", label: "Platform status" },
];

export default function Footer() {
  return (
    <footer className="border-t border-black/8 bg-background">
      <div className={`${pageContainerClass} py-14 sm:py-20`}>
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-3 sm:col-span-2 lg:col-span-1">
            <Link
              href="/"
              className="flex w-fit items-center gap-2 text-[15px] font-medium text-foreground"
            >
              <Supadrive className="h-5 w-auto" />
              {siteConfig.name}
            </Link>
            <p className="max-w-xs text-[13.5px] leading-relaxed text-muted-foreground text-pretty">
              Shared cloud drives backed by Amazon S3 or Cloudflare R2.
            </p>
          </div>

          <div className="flex flex-col gap-2.5">
            <p className="text-[13px] font-medium text-foreground">Product</p>
            <ul className="flex flex-col gap-2">
              {productLinks.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-2.5">
            <p className="text-[13px] font-medium text-foreground">Resources</p>
            <ul className="flex flex-col gap-2">
              {resourceLinks.map((link) => (
                <li key={link.href}>
                  <Link
                    href={link.href}
                    className="text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-2.5">
            <p className="text-[13px] font-medium text-foreground">Source</p>
            <ul className="flex flex-col gap-2">
              <li>
                <a
                  href={siteConfig.links.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  GitHub
                </a>
              </li>
              <li>
                <a
                  href={`${siteConfig.links.github}/tree/main/runtime/cmd/supadrive-bench`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[13.5px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  Benchmark suite
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col justify-between gap-2 border-t border-black/8 pt-6 text-xs text-neutral-400 sm:flex-row">
          <p>{siteConfig.name} · Open-source shared cloud drives</p>
          <p>macOS, Linux, Windows, HTTP API, SDK, and MCP</p>
        </div>
      </div>
    </footer>
  );
}
