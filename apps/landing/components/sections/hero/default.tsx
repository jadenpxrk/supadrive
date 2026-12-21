import Link from "next/link";

import { HeroPreview } from "@/components/hero-preview";
import { siteConfig } from "@/config/site";
import { pageContainerClass, pillLinkClass } from "@/lib/layout";
import { cn } from "@/lib/utils";

interface HeroProps {
  title?: string;
  className?: string;
}

export default function Hero({
  title = "Shared cloud drives for AI agents and massive files.",
  className,
}: HeroProps) {
  return (
    <section className={cn("relative flex flex-col items-center", className)}>
      <div className={cn(pageContainerClass, "pt-14 pb-10 sm:pt-20 sm:pb-12")}>
        <div className="flex max-w-xl flex-col gap-5">
          <h1 className="text-[34px] leading-[1.1] font-medium tracking-[-0.03em] text-foreground sm:text-[44px]">
            {title}
          </h1>

          <p className="max-w-[46ch] text-[15px] leading-[1.6] text-muted-foreground text-pretty sm:text-[16px]">
            Unlimited storage backed by Amazon S3 or Cloudflare R2. Works like a
            normal folder on macOS, Linux, and Windows, plus an HTTP API, SDK,
            and MCP server.
          </p>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <a
              href={siteConfig.links.github}
              target="_blank"
              rel="noopener noreferrer"
              className={pillLinkClass}
            >
              View on GitHub
            </a>
            <Link
              href="/use-cases"
              className="text-[14px] font-medium text-neutral-600 transition-colors hover:text-foreground"
            >
              Explore use cases &rarr;
            </Link>
          </div>
        </div>
      </div>

      <div className={cn(pageContainerClass, "pb-20 sm:pb-28")}>
        <HeroPreview />
      </div>
    </section>
  );
}
