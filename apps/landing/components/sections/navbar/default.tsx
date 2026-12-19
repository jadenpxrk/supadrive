import Link from "next/link";

import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";
import { cn } from "@/lib/utils";

import Supadrive from "../../logos/supadrive";
import { Button } from "../../ui/button";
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
        "border-border/60 bg-background/90 sticky top-0 z-50 border-b backdrop-blur-md",
        className,
      )}
    >
      <div className={pageContainerClass}>
        <NavbarComponent className="gap-4 py-3.5">
          <NavbarLeft>
            <Link
              href="/"
              className="flex items-center gap-2 text-base font-medium whitespace-nowrap"
            >
              <Supadrive className="h-6 w-auto" />
              {siteConfig.name}
            </Link>
          </NavbarLeft>

          <NavbarCenter className="hidden gap-6 md:flex">
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="text-muted-foreground hover:text-foreground text-sm transition-colors"
              >
                {link.label}
              </Link>
            ))}
          </NavbarCenter>

          <NavbarRight className="gap-3">
            <div className="flex items-center gap-4 md:hidden">
              {navLinks.slice(1, 3).map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className="text-muted-foreground hover:text-foreground text-sm transition-colors"
                >
                  {link.label}
                </Link>
              ))}
            </div>
            <Button asChild size="sm" variant="outline">
              <a
                href={siteConfig.links.github}
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub
              </a>
            </Button>
          </NavbarRight>
        </NavbarComponent>
      </div>
    </header>
  );
}
