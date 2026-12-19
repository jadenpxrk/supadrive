import type { Metadata } from "next";

import Architecture from "@/components/sections/architecture/default";
import Capabilities from "@/components/sections/capabilities/default";
import FAQ from "@/components/sections/faq/default";
import Footer from "@/components/sections/footer/default";
import Hero from "@/components/sections/hero/default";
import Navbar from "@/components/sections/navbar/default";
import { siteConfig } from "@/config/site";

export const metadata: Metadata = {
  title: siteConfig.seo.title,
  description: siteConfig.seo.description,
  alternates: {
    canonical: "/",
  },
};

export default function Home() {
  return (
    <div className="bg-background text-foreground relative flex min-h-screen w-full flex-col overflow-x-clip">
      <Navbar />
      <main className="flex-1">
        <Hero />
        <Capabilities />
        <Architecture />
        <FAQ />
      </main>
      <Footer />
    </div>
  );
}
