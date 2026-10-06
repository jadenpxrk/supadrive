import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";

const styles = stylex.create({
  root: { containerType: "inline-size" },
});

export type QueryContainerProps = {
  id?: string;
  containerName?: string;
  children?: React.ReactNode;
};

export function QueryContainer({ id, containerName, children }: QueryContainerProps) {
  return (
    <div {...sx(styles.root)} data-container-name={containerName} id={id}>
      {children}
    </div>
  );
}
