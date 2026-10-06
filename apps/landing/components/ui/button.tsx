import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { supadriveButtonEffects } from "@/lib/button-effects";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border text-sm font-medium transition-[color,background-color,border-color,box-shadow,opacity] duration-200 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: cn("border-primary bg-primary text-primary-foreground hover:bg-[#6971d9]", supadriveButtonEffects),
        destructive:
          "border-destructive bg-destructive text-primary-foreground hover:bg-destructive",
        outline:
          "border-input bg-background hover:border-ring hover:bg-accent hover:text-accent-foreground",
        glow: "border-primary bg-primary text-primary-foreground hover:bg-[#6971d9]",
        secondary:
          "border-secondary bg-secondary text-secondary-foreground hover:border-ring",
        ghost: "border-transparent hover:bg-accent hover:text-accent-foreground",
        link: "border-transparent text-foreground underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-4 py-2",
        xs: "h-8 rounded-md px-2.5 text-sm",
        sm: "h-8 rounded-md px-3 text-sm",
        lg: "h-10 rounded-md px-5",
        xl: "h-11 rounded-md px-6 text-base",
        icon: "size-9",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
