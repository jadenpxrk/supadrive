import Link from "next/link";

import { HeroPreview } from "@/components/hero-preview";
import { Button } from "@/components/ui/button";
import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";
import { cn } from "@/lib/utils";

interface HeroProps {
  title?: string;
  className?: string;
}

export default function Hero({
  title = "The shared POSIX filesystem for agents and large files.",
  className,
}: HeroProps) {
  return (
    <section className={cn("relative flex flex-col items-center", className)}>
      <div className={cn(pageContainerClass, "relative py-12 sm:py-20")}>
        <div className="flex flex-col gap-7">
          <div className="relative w-fit max-w-3xl">
            <h1 className="px-2 py-1 text-3xl leading-tight font-medium tracking-tight text-balance sm:text-4xl">
              {title}
            </h1>
            <div className="border-brand bg-brand/8 pointer-events-none absolute inset-0 border border-dashed" />
          </div>

          <div className="text-muted-foreground flex max-w-2xl flex-col gap-3 text-base leading-relaxed">
            <p>
              Infinite space on any machine, backed by object storage. Shared
              drives for Linux sandboxes and macOS.
            </p>
            <p className="text-sm">
              Linux FUSE CLI and macOS 26 FSKit. Windows WinFsp experimental.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button asChild className="w-fit">
              <a
                href={siteConfig.links.github}
                target="_blank"
                rel="noopener noreferrer"
              >
                View on GitHub
              </a>
            </Button>
            <Button asChild variant="outline" className="w-fit">
              <Link href="/use-cases">Explore Use Cases</Link>
            </Button>
          </div>
        </div>
      </div>

      <div className={cn(pageContainerClass, "pb-16 sm:pb-24")}>
        <HeroPreview />
      </div>
    </section>
  );
}
