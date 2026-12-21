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
  title = "Cloud storage that works like a shared local folder.",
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
              Use S3 or Cloudflare R2 like a local folder on any Mac, Linux
              machine, or cloud sandbox without filling up your disk. Give every
              AI agent its own branch, share live folders with teammates, or
              connect straight to a bucket with no server to run.
            </p>
            <p className="text-sm">
              Works on macOS, Linux, and Windows, plus a web API, TypeScript
              SDK, and MCP server.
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
