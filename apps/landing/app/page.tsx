import type { Metadata } from "next";

import Hero from "../components/sections/hero/default";
import Navbar from "../components/sections/navbar/default";
import { siteConfig } from "../config/site";

export const metadata: Metadata = {
  title: siteConfig.seo.title,
  description: siteConfig.seo.description,
  alternates: {
    canonical: "/",
  },
};

export default function Home() {
  return (
    <main className="bg-background text-foreground relative min-h-screen w-full overflow-hidden">
      <Navbar />
      <Hero />
    </main>
  );
}
