export const siteConfig = {
  name: "Supadrive",
  url: "https://supadrive.app",
  ogImage: "/og.jpg",
  description:
    "Turn cloud storage into a shared local folder for AI agents, teammates, and large files. Backed by Amazon S3 or Cloudflare R2.",
  seo: {
    title: "Supadrive",
    description:
      "Turn Amazon S3 or Cloudflare R2 into a shared local folder on macOS, Linux, and Windows. Open huge files with zero disk used, branch folders for AI agents, or connect straight to a bucket with no server.",
    keywords: [
      "Supadrive",
      "cloud storage as local folder",
      "AI agent storage",
      "shared cloud drive",
      "Cloudflare R2",
      "Amazon S3",
      "macOS",
      "Linux",
      "Windows",
      "branching",
      "MCP",
      "end-to-end encryption",
    ],
  },
  links: {
    github: "https://github.com/jadenpxrk/supadrive",
  },
};

export type SiteConfig = typeof siteConfig;
