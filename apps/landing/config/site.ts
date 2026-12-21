export const siteConfig = {
  name: "Supadrive",
  url: "https://supadrive.app",
  ogImage: "/og.jpg",
  description:
    "Shared cloud drives for AI agents and massive files, backed by Amazon S3 or Cloudflare R2.",
  seo: {
    title: "Supadrive",
    description:
      "Unlimited cloud storage backed by Amazon S3 or Cloudflare R2 that works like a normal folder on macOS, Linux, and Windows. Open huge files with zero disk used and branch folders for AI agents.",
    keywords: [
      "Supadrive",
      "shared cloud drive",
      "AI agent storage",
      "cloud storage as local folder",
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
