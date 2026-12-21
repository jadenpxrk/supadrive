import { pageContainerClass } from "@/lib/layout";

const buildBars = [
  {
    label: "Direct S3 (memory sync)",
    value: "0.18 s",
    percent: 31,
    tone: "bg-foreground",
  },
  {
    label: "Team mode (crash-safe sync)",
    value: "0.57 s",
    percent: 100,
    tone: "bg-neutral-400",
  },
];

export default function Architecture() {
  return (
    <section id="benchmarks" className="scroll-mt-16 py-20 sm:py-28">
      <div className={pageContainerClass}>
        <div className="mx-auto max-w-2xl text-center">
          <h2 className="text-[28px] leading-[1.15] font-medium tracking-[-0.025em] text-foreground sm:text-[36px]">
            Compile software at near-local speed
          </h2>
          <p className="mt-3 text-[15px] leading-[1.6] text-muted-foreground text-pretty">
            8-package Go build inside our local Docker verification suite. Small
            files bundle automatically and large files transfer straight to S3
            or Cloudflare R2.
          </p>
        </div>

        <div className="mx-auto mt-10 max-w-2xl rounded-2xl bg-muted p-6 sm:p-8">
          <div className="flex flex-col gap-5">
            {buildBars.map((bar) => (
              <div key={bar.label} className="flex flex-col gap-2">
                <div className="flex items-baseline justify-between text-sm">
                  <span className="font-medium text-neutral-900">
                    {bar.label}
                  </span>
                  <span className="font-mono text-neutral-600 tabular-nums">
                    {bar.value}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-neutral-200/80">
                  <div
                    className={`h-full rounded-full ${bar.tone}`}
                    style={{ width: `${bar.percent}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-8 grid gap-4 border-t border-black/6 pt-6 sm:grid-cols-2">
            <div>
              <p className="font-mono text-2xl font-medium tracking-tight text-foreground tabular-nums">
                11 ms
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Live cross-machine updates in team mode
              </p>
            </div>
            <div>
              <p className="font-mono text-2xl font-medium tracking-tight text-foreground tabular-nums">
                64 ms
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Cross-machine sync in serverless direct S3 mode
              </p>
            </div>
          </div>

          <div className="mt-6 overflow-hidden rounded-xl bg-[#12131a] px-4 py-3 font-mono text-xs text-white/80">
            <code className="block overflow-x-auto whitespace-nowrap">
              ./runtime/bench/compile-bench.sh /mnt/workspace 20
            </code>
          </div>
        </div>
      </div>
    </section>
  );
}
