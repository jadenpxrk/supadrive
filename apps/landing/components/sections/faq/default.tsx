import { IconChevronDown } from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

const faqs = [
  {
    question: "What is Supadrive?",
    answer:
      "Supadrive turns Amazon S3 or Cloudflare R2 into a shared folder for people and AI agents. Files open on macOS, Linux, and Windows without filling your disk, and stay safe in cloud storage as machines come and go.",
  },
  {
    question: "How do I connect a cloud sandbox?",
    answer:
      "Run supadrive mount /mnt/workspace with your access key to join a shared drive, or supadrive mount s3://my-bucket/folder /mnt/workspace to connect straight to a bucket with no server. In containers without local folders, use the HTTP API, TypeScript SDK, or MCP server.",
  },
  {
    question: "How can agents work in parallel on the same project?",
    answer:
      "Create a branch per agent with supadrive branch create agent-1 --from main. Branching takes milliseconds without copying files, and you can preview conflicts before merging changes back to main.",
  },
  {
    question: "What happens when a sandbox shuts down?",
    answer:
      "Your files live in your S3 or Cloudflare R2 bucket. Any new laptop, server, or sandbox can open the same drive or branch and pick up right where the last machine left off.",
  },
  {
    question: "Does every machine need a full copy of the project?",
    answer:
      "No. Supadrive fetches only the parts of files your apps read and caches them locally, so you can work on projects much larger than your computer's disk.",
  },
  {
    question: "How do I control what each agent or teammate can access?",
    answer:
      "Issue read-only or read-write keys scoped to one drive or branch, give them an expiry, or revoke them anytime to disconnect active machines right away.",
  },
  {
    question: "Can I bring my own bucket and encrypt my files?",
    answer:
      "Yes. Point Supadrive at your own Amazon S3 or Cloudflare R2 bucket, and choose managed encryption with key rotation or end-to-end encryption where even the server cannot read file names or contents.",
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
            <p className="text-muted-foreground text-sm leading-relaxed text-pretty">
              Answers on setup, branching, persistence, security, and platform
              support.
            </p>
          </div>

          <div className="border-border divide-border divide-y overflow-hidden rounded-lg border">
            {faqs.map((item) => (
              <details key={item.question} className="group bg-background">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-left text-sm font-medium transition-colors hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                  <span>{item.question}</span>
                  <IconChevronDown className="text-muted-foreground size-4 shrink-0 transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <div className="text-muted-foreground px-5 pb-4 text-sm leading-relaxed text-pretty">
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
