export const siteConfig = {
  name: "Supadrive",
  url: "https://supadrive.app",
  ogImage: "/og.jpg",
  description:
    "The shared POSIX filesystem for AI agents, sandboxes, CI runners, and large files. Backed by S3-compatible object storage.",
  seo: {
    title: "Supadrive",
    description:
      "Mount a shared POSIX filesystem backed by Cloudflare R2 or Amazon S3 on macOS and Linux. On-demand streaming, copy-on-write branching, scoped keys, and envelope encryption.",
    keywords: [
      "Supadrive",
      "shared POSIX filesystem",
      "AI agent filesystem",
      "sandbox storage",
      "Linux FUSE",
      "macOS FSKit",
      "Cloudflare R2",
      "Amazon S3",
      "copy-on-write branching",
      "BYO bucket",
      "0 bytes on disk",
      "cloud filesystem",
    ],
  },
  links: {
    github: "https://github.com/jadenpxrk/supadrive",
  },
};

export type SiteConfig = typeof siteConfig;
