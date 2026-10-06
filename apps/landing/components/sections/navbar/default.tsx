import Link from "next/link";

import { siteConfig } from "@/config/site";
import { pageContainerClass } from "@/lib/layout";
import { cn } from "@/lib/utils";

import Supadrive from "../../logos/supadrive";
import {
  Navbar as NavbarComponent,
  NavbarLeft,
} from "../../ui/navbar";

interface NavbarProps {
  className?: string;
}

export default function Navbar({ className }: NavbarProps) {
  return (
    <header className={cn("sticky top-0 z-50", className)}>
      <div className={pageContainerClass}>
        <NavbarComponent>
          <NavbarLeft>
            <Link
              href="/"
              className="flex items-center gap-2 text-base font-medium"
            >
              <Supadrive className="h-6 w-auto" />
              {siteConfig.name}
            </Link>
          </NavbarLeft>
        </NavbarComponent>
      </div>
    </header>
  );
}
