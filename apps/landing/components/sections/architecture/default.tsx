import { pageContainerClass } from "@/lib/layout";

const highlights = [
  {
    value: "11 ms",
    label: "Live cross-machine sync",
    detail: "Edits propagate across connected machines in team mode.",
  },
  {
    value: "0.18 s",
    label: "8-package Go build",
    detail: "Compiled directly inside a bucket-backed Linux folder.",
  },
  {
    value: "0 B",
    label: "Local disk used upfront",
    detail: "Files stay in S3 or R2 until an app reads or pins them.",
  },
];

export default function Architecture() {
  return (
    <section
      id="benchmarks"
      className="border-border bg-muted/30 scroll-mt-16 border-t"
    >
      <div className={`${pageContainerClass} py-16 sm:py-24`}>
        <div className="mb-12 flex max-w-2xl flex-col gap-3">
          <p className="text-primary font-mono text-xs uppercase tracking-wider">
            Performance
          </p>
          <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance sm:text-3xl">
            Fast enough for compilers, git, and agent loops.
          </h2>
          <p className="text-muted-foreground text-base leading-relaxed text-pretty">
            Small files bundle together automatically, local caching keeps
            repeat reads snappy, and large files stream straight to S3 or R2.
          </p>
        </div>

        <div className="mb-8 grid gap-4 md:grid-cols-3">
          {highlights.map((item) => (
            <div
              key={item.label}
              className="border-border bg-background flex flex-col gap-2 rounded-lg border p-6"
            >
              <span className="text-foreground font-mono text-3xl font-medium tracking-tight tabular-nums">
                {item.value}
              </span>
              <h3 className="text-foreground text-sm font-medium">
                {item.label}
              </h3>
              <p className="text-muted-foreground text-sm leading-relaxed text-pretty">
                {item.detail}
              </p>
            </div>
          ))}
        </div>

        <div className="border-border bg-background overflow-hidden rounded-lg border">
          <div className="grid gap-6 p-6 lg:grid-cols-[1fr_1.1fr] lg:items-center">
            <div className="flex flex-col gap-2">
              <h3 className="text-foreground text-base font-medium">
                Test it on your own bucket
              </h3>
              <p className="text-muted-foreground text-sm leading-relaxed text-pretty">
                The numbers above come from the local Docker suite in the repo.
                Run the same file I/O and compile benchmarks against your own
                region and storage bucket.
              </p>
            </div>
            <pre className="overflow-x-auto rounded-md bg-[#111322] p-4 font-mono text-[13px] leading-relaxed text-[#E6E8F7]">
              <code>{`go -C runtime run ./cmd/supadrive-bench \\
  --dir /mnt/workspace --files 200 --threads 8 --size 4096

./runtime/bench/compile-bench.sh /mnt/workspace 20`}</code>
            </pre>
          </div>
        </div>
      </div>
    </section>
  );
}
