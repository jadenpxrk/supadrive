import { ProductDemo } from "@/components/product-demo";
import { Button } from "@/components/ui/button";
import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";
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
      <div className={cn(pageContainerClass, "relative py-12 sm:py-20")}>
        <div className="flex flex-col gap-8">
          <div className="relative w-fit max-w-full">
            <h1 className="px-1.5 py-0.5 text-2xl leading-tight font-medium">
              {title}
            </h1>
            <div className="border-brand bg-brand/8 pointer-events-none absolute inset-0 border border-dashed" />
          </div>

          <div className="text-muted-foreground flex max-w-2xl flex-col gap-3 text-sm leading-relaxed">
            <p>
              Turn Amazon S3 or Cloudflare R2 into a normal local folder with 0
              bytes used on disk. Open huge files on demand, branch folders for
              parallel agents, or connect straight to a bucket with no server.
            </p>
            <p>macOS, Linux, and Windows · HTTP API, SDK, and MCP</p>
          </div>

          <Button asChild className="w-fit">
            <a
              href={siteConfig.links.github}
              target="_blank"
              rel="noopener noreferrer"
            >
              View on GitHub
            </a>
          </Button>
        </div>
      </div>

      <div className={cn(pageContainerClass, "pb-12 sm:pb-20")}>
        <div id="supadrive-demo">
          <ProductDemo />
        </div>
      </div>
    </section>
  );
}
