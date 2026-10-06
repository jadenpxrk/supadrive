import type * as React from "react";

import { sx } from "../../lib/stylex";
import { accessibilityProps, boxStyles, type BoxStyleFields } from "./shared";

export type BoxProps = BoxStyleFields & {
  children?: React.ReactNode;
};

export function Box({ children, ...props }: BoxProps) {
  return (
    <div {...accessibilityProps(props)} {...sx(boxStyles(props))}>
      {children}
    </div>
  );
}
