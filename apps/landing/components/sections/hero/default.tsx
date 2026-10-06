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
  title = "Cloud storage as local files. Stream on demand, 0 bytes on disk.",
  className,
}: HeroProps) {
  return (
    <section
      className={cn(
        "relative flex flex-col items-center",
        className,
      )}
    >
        <div className={cn(pageContainerClass, "relative py-12 sm:py-20")}>
          <div className="flex flex-col gap-8">
            <div className="relative w-fit max-w-full">
              <h1 className="text-2xl leading-tight font-medium text-balance">
                {title}
              </h1>
              <div className="pointer-events-none absolute inset-0 border border-dashed border-brand bg-brand/8" />
            </div>

            <div className="text-muted-foreground flex flex-col gap-3 text-sm">
              <p>
                Browse your files in Spaces. Open them in the apps you already
                use, with file data streamed as you need it.
              </p>
              <p>macOS and Windows · Linux coming soon</p>
            </div>

            <Button asChild className="w-fit">
              <a href={siteConfig.links.github}>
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
