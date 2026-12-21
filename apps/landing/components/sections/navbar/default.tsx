import Link from "next/link";

import { siteConfig } from "@/config/site";
import { pageContainerClass, pillLinkClass } from "@/lib/layout";
import { cn } from "@/lib/utils";

import Supadrive from "../../logos/supadrive";
import {
  Navbar as NavbarComponent,
  NavbarCenter,
  NavbarLeft,
  NavbarRight,
} from "../../ui/navbar";

interface NavbarProps {
  className?: string;
}

const navLinks = [
  { href: "/#product", label: "Product" },
  { href: "/use-cases", label: "Use Cases" },
  { href: "/about", label: "About" },
  { href: "/#faq", label: "FAQ" },
];

export default function Navbar({ className }: NavbarProps) {
  return (
    <header
      className={cn(
        "bg-background/85 sticky top-0 z-50 backdrop-blur-md",
        className,
      )}
    >
      <div className={pageContainerClass}>
        <NavbarComponent className="gap-4 py-4">
          <NavbarLeft>
            <Link
              href="/"
              className="flex items-center gap-2 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap text-foreground"
            >
              <Supadrive className="h-5 w-auto" />
              {siteConfig.name}
            </Link>
          </NavbarLeft>

          <NavbarCenter className="hidden gap-7 md:flex">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="text-[14px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {link.label}
              </Link>
            ))}
          </NavbarCenter>

          <NavbarRight className="gap-4">
            <div className="flex items-center gap-4 md:hidden">
              {navLinks.slice(1, 3).map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="text-[13px] text-muted-foreground transition-colors hover:text-foreground"
                >
                  {link.label}
                </Link>
              ))}
            </div>
            <a
              href={siteConfig.links.github}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(pillLinkClass, "h-8 px-4 text-[13px]")}
            >
              View on GitHub
            </a>
          </NavbarRight>
        </NavbarComponent>
      </div>
    </header>
  );
}
