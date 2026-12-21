import { IconChevronDown } from "@tabler/icons-react";

import { pageContainerClass } from "@/lib/layout";

const faqs = [
  {
    question: "What is Supadrive?",
    answer:
      "Supadrive turns Amazon S3 or Cloudflare R2 into a shared local folder for macOS, Linux, Windows, and AI agents. Files appear right away without filling up your disk, and you can also read or write them through a web API, TypeScript SDK, or MCP server.",
  },
  {
    question: "How do I connect a cloud sandbox?",
    answer:
      "In team mode, pass your server URL and an access key to supadrive mount /mnt/workspace. If you do not want to run a server or database, connect your bucket directly with supadrive mount s3://my-bucket/folder /mnt/workspace. In containers without local folders, use the HTTP API or MCP endpoint with the same key.",
  },
  {
    question: "How do parallel agents avoid overwriting each other?",
    answer:
      "Create a branch per agent with supadrive branch create agent-1 --from main. Branching is instant and does not duplicate files. When an agent finishes, preview any conflicts and merge its changes back to main cleanly.",
  },
  {
    question: "Do files stay saved if a sandbox shuts down?",
    answer:
      "Yes. Your files live in your S3 or Cloudflare R2 bucket. In team mode, saved files are recorded immediately; in direct bucket mode, you can pick fast in-memory saves that upload on disconnect or immediate cloud saves on every flush.",
  },
  {
    question: "How do access keys work?",
    answer:
      "You can create read-only, read-write, or admin keys locked to a single drive or branch, give them an expiration time, mint narrower child keys, and revoke them anytime to disconnect active machines right away.",
  },
  {
    question: "How does it work across macOS and Linux?",
    answer:
      "On macOS, drives show up right in Finder under /Volumes/<drive-name> through the desktop app or CLI, with offline pinning when you want local copies. On Linux, the single standalone CLI opens drives as local folders on servers, CI runners, and cloud sandboxes.",
  },
  {
    question: "How are files encrypted?",
    answer:
      "Supadrive supports standard server-managed encryption with optional AWS KMS and live key rotation, plus end-to-end encryption where file names and contents are encrypted on your device so even the server cannot read them.",
  },
  {
    question: "Can I bring my own S3 or Cloudflare R2 bucket?",
    answer:
      "Yes. Point Supadrive at your own Amazon S3 or Cloudflare R2 bucket so all of your files stay in storage you own and control.",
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
              Practical details on setup, branching, persistence, security,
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
