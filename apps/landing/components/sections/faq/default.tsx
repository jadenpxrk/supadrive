import { IconChevronDown } from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

const faqs = [
  {
    question: "What is Supadrive?",
    answer:
      "Supadrive is a shared POSIX cloud filesystem backed by S3-compatible object storage such as Cloudflare R2 or Amazon S3. You can mount the same drive on macOS via FSKit, on Linux via the pure-Go FUSE CLI, or access it over the HTTPS Files API.",
  },
  {
    question: "How do I connect a Linux sandbox?",
    answer:
      "Export SUPADRIVE_API_URL and a scoped SUPADRIVE_KEY, then run supadrive mount --key \"$SUPADRIVE_KEY\" /mnt/workspace. In containers without /dev/fuse, call the HTTPS Files API endpoints such as GET /v1/files/tree, PUT /v1/files/content, and GET /v1/files/versions using the same bearer key.",
  },
  {
    question: "How do parallel agents avoid overwriting each other?",
    answer:
      "Create a branch per agent with supadrive branch create agent-1 --from main. Branches are O(1) copy-on-write pointers over refcounted content-addressed blobs, so forking is instant. When an agent finishes, land its branch back onto main with --strategy fail to catch conflicts or --strategy source_wins to override.",
  },
  {
    question: "Do files persist after a sandbox shuts down?",
    answer:
      "Yes. Committed objects live in your configured S3-compatible bucket and metadata, branches, and version records live in Postgres. Ephemeral sandboxes only keep temporary cache and writeback state; wait for flush or unmount cleanly before terminating a runner.",
  },
  {
    question: "How do scoped access keys work?",
    answer:
      "Access keys can be restricted to read or write permissions, locked to a single drive or a single branch, given an expiration duration in seconds, and revoked at any time via the CLI or API.",
  },
  {
    question: "What is the difference between macOS FSKit and Linux FUSE?",
    answer:
      "On macOS 26+, the Supadrive desktop app mounts filespaces natively at /Volumes/<filespace-name> using Apple FSKit with Finder integration and offline pinning. On Linux, the standalone supadrive CLI uses pure-Go go-fuse/v2 for headless servers, CI runners, and sandboxes.",
  },
  {
    question: "How are files encrypted?",
    answer:
      "Blobs use AES-256-GCM envelope encryption (SDE1 format with per-blob random IV, authentication tag, and AAD). Data encryption keys can be wrapped with a local master key or optionally with AWS KMS.",
  },
  {
    question: "Can I bring my own S3 or Cloudflare R2 bucket?",
    answer:
      "Yes. Supadrive supports S3-compatible object storage endpoints, including Amazon S3 and Cloudflare R2, so teams can store file data in buckets they own and manage.",
  },
];

export default function FAQ() {
  return (
    <section id="faq" className="border-border scroll-mt-16 border-t">
      <div className={`${pageContainerClass} py-16 sm:py-24`}>
        <div className="grid gap-10 lg:grid-cols-[320px_1fr]">
          <div className="flex flex-col gap-3">
            <p className="text-primary font-mono text-xs uppercase tracking-wider">
              FAQ
            </p>
            <h2 className="text-2xl leading-tight font-medium tracking-tight text-balance">
              Common questions
            </h2>
            <p className="text-muted-foreground text-sm leading-relaxed">
              Practical details on mounting, branching, persistence, security,
              and supported platforms.
            </p>
          </div>

          <div className="border-border divide-border divide-y overflow-hidden rounded-lg border">
            {faqs.map((item) => (
              <details key={item.question} className="group bg-background">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-left text-sm font-medium transition-colors hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                  <span>{item.question}</span>
                  <IconChevronDown className="text-muted-foreground size-4 shrink-0 transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <div className="text-muted-foreground px-5 pb-4 text-sm leading-relaxed">
                  {item.answer}
                </div>
              </details>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
