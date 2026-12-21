import { pageContainerClass } from "@/lib/layout";

const architectureSteps = [
  {
    step: "01",
    title: "Team mode or direct bucket mode",
    description:
      "Run the Supadrive server when machines share folders and need live updates, file locks, desktop apps, and MCP, or point the CLI straight at an S3 or R2 bucket with no database to manage.",
  },
  {
    step: "02",
    title: "Files stream straight to your bucket",
    description:
      "Large files transfer directly between your machine and Amazon S3 or Cloudflare R2, and small files bundle together automatically for fast cloud uploads.",
  },
  {
    step: "03",
    title: "Local speed with your choice of sync",
    description:
      "Local caching keeps reads and writes snappy. Pick crash-safe saves when teammates and agents share files, or fast in-memory saves for throwaway cloud sandboxes.",
  },
];

const benchPhases = [
  {
    phase: "create_async",
    detail: "Concurrent file creation and close without per-file fsync.",
  },
  {
    phase: "create_fsync",
    detail: "Concurrent file creation with explicit fsync before close for durable latency.",
  },
  {
    phase: "read_seq",
    detail: "Sequential read throughput and p50/p95/p99 latency across created files.",
  },
  {
    phase: "read_rand",
    detail: "Randomized read order with a fixed seed to measure non-sequential access.",
  },
];

export default function Architecture() {
  return (
    <section
      id="architecture"
      className="border-border bg-muted/30 scroll-mt-16 border-t"
    >
      <div className={`${pageContainerClass} py-16 sm:py-24`}>
        <div className="mb-12 flex max-w-2xl flex-col gap-3">
          <p className="text-primary font-mono text-xs uppercase tracking-wider">
            Architecture and benchmarks
          </p>
          <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance sm:text-3xl">
            Built for speed, with benchmarks you can run yourself.
          </h2>
          <p className="text-muted-foreground text-sm leading-relaxed sm:text-base">
            We publish the benchmark harness directly in the repository instead
            of cherry-picked marketing charts. Run it against your own drive,
            bucket region, and durability target.
          </p>
        </div>

        <div className="mb-12 grid gap-4 md:grid-cols-3">
          {architectureSteps.map((item) => (
            <div
              key={item.step}
              className="border-border bg-background flex flex-col gap-3 rounded-lg border p-6"
            >
              <span className="text-primary font-mono text-xs">{item.step}</span>
              <h3 className="text-foreground text-base font-medium">
                {item.title}
              </h3>
              <p className="text-muted-foreground text-sm leading-relaxed">
                {item.description}
              </p>
            </div>
          ))}
        </div>

        <div
          id="benchmarks"
          className="border-border bg-background scroll-mt-20 overflow-hidden rounded-lg border"
        >
          <div className="grid lg:grid-cols-[1.1fr_1fr]">
            <div className="border-border flex flex-col justify-between gap-6 border-b p-6 lg:border-r lg:border-b-0">
              <div className="flex flex-col gap-2">
                <h3 className="text-foreground text-base font-medium">
                  Reproducible benchmark harness
                </h3>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  Use <code className="text-foreground font-mono text-xs">runtime/cmd/supadrive-bench</code>{" "}
                  for file I/O latency and throughput with JSON output, and{" "}
                  <code className="text-foreground font-mono text-xs">runtime/bench/compile-bench.sh</code>{" "}
                  for multi-package Go build wall time inside a Supadrive folder.
                </p>
              </div>
              <pre className="overflow-x-auto rounded-md bg-[#111322] p-4 font-mono text-[13px] leading-relaxed text-[#E6E8F7]">
                <code>{`go -C runtime run ./cmd/supadrive-bench \\
  --dir /mnt/workspace \\
  --files 200 --threads 8 --size 4096

./runtime/bench/compile-bench.sh /mnt/workspace 20`}</code>
              </pre>
            </div>

            <div className="flex flex-col gap-4 p-6">
              <div>
                <h4 className="text-foreground text-sm font-medium">
                  Separate async and durable phases
                </h4>
                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                  <code className="text-foreground font-mono">supadrive-bench</code>{" "}
                  always reports buffered writes separately from explicit fsync
                  writes alongside p50, p95, and p99 latency.
                </p>
              </div>
              <dl className="divide-border/70 divide-y text-sm">
                {benchPhases.map((item) => (
                  <div key={item.phase} className="py-2.5 first:pt-0 last:pb-0">
                    <dt className="text-foreground font-mono text-xs font-medium">
                      {item.phase}
                    </dt>
                    <dd className="text-muted-foreground mt-0.5 text-xs leading-relaxed">
                      {item.detail}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
