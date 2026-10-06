import { Tooltip, TooltipContent, TooltipTrigger } from "@supadrive/ui";
import type { ReactElement } from "react";

export function IconTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
