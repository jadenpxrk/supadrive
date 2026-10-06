export const siteConfig = {
  name: "Supadrive",
  url: "https://supadrive.app",
  ogImage: "/og.jpg",
  description:
    "Cloud storage as local files. Stream on demand, 0 bytes on disk.",
  seo: {
    title: "Supadrive",
    description:
      "Mount your cloud bucket as a local folder on Mac and Windows. Open, stream, and search files with 0 bytes on disk.",
    keywords: [
      "Supadrive",
      "cloud storage",
      "cloud files",
      "local folder",
      "Finder",
      "File Explorer",
      "macOS",
      "Windows",
      "Cloudflare R2",
      "0 bytes on disk",
      "stream on demand",
      "cloud filesystem",
    ],
  },
  links: {
    github: "https://github.com/jadenpxrk/supadrive",
  },
};

export type SiteConfig = typeof siteConfig;
