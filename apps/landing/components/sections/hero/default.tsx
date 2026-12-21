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

const pillars = [
  {
    title: "Zero disk used",
    description:
      "Open multi-terabyte folders right away. Only the slices your apps read are downloaded locally.",
  },
  {
    title: "Built for agents",
    description:
      "Run git, package installs, and compilers at near-local speed across sandboxes and servers.",
  },
  {
    title: "Instant branches and history",
    description:
      "Fork a folder per agent in milliseconds without copying files, and roll back any file anytime.",
  },
];

export default function Hero({
  title = "Shared cloud drives for AI agents and massive files.",
  className,
}: HeroProps) {
  return (
    <section className={cn("relative flex flex-col items-center", className)}>
      <div className={cn(pageContainerClass, "relative py-12 sm:py-20")}>
        <div className="flex flex-col gap-6">
          <div className="relative w-fit max-w-3xl">
            <h1 className="px-2 py-1 text-3xl leading-tight font-medium tracking-tight text-balance sm:text-4xl">
              {title}
            </h1>
            <div className="border-brand bg-brand/8 pointer-events-none absolute inset-0 border border-dashed" />
          </div>

          <p className="text-muted-foreground max-w-xl text-base leading-relaxed text-pretty sm:text-lg">
            Unlimited storage backed by Amazon S3 or Cloudflare R2 that works
            like a normal folder on macOS, Linux, and Windows.
          </p>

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
              <Link href="/use-cases">Explore use cases</Link>
            </Button>
          </div>
        </div>
      </div>

      <div className={cn(pageContainerClass, "flex flex-col gap-10 pb-16 sm:pb-24")}>
        <HeroPreview />

        <div className="border-border grid gap-6 border-t pt-8 sm:grid-cols-3">
          {pillars.map((pillar) => (
            <div key={pillar.title} className="flex flex-col gap-1.5">
              <h2 className="text-foreground text-sm font-medium">
                {pillar.title}
              </h2>
              <p className="text-muted-foreground text-sm leading-relaxed text-pretty">
                {pillar.description}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
