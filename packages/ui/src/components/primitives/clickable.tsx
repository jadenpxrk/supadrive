import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { sx } from "../../lib/stylex";
import { focus } from "../../styles/common.stylex";
import { accessibilityProps, boxStyles, type BoxStyleFields } from "./shared";

const styles = stylex.create({
  root: {
    display: "inline-flex",
    minWidth: 0,
    alignItems: "center",
    textAlign: "left",
    borderWidth: 0,
    backgroundColor: "transparent",
    pointerEvents: { default: null, ":disabled": "none" },
    opacity: { default: null, ":disabled": 0.5 },
  },
  ariaDisabled: { pointerEvents: "none", opacity: 0.5 },
});

export type ClickableProps = BoxStyleFields & {
  type?: "button" | "reset" | "submit";
  interestFor?: string;
  disabled?: boolean;
  download?: string;
  target?: "auto" | "_blank" | "_self" | "_parent" | "_top";
  lang?: string;
  command?: "--auto" | "--show" | "--hide" | "--toggle" | "--copy";
  commandFor?: string;
  loading?: boolean;
  href?: string;
  children?: React.ReactNode;
  onClick?: React.MouseEventHandler;
  onFocus?: React.FocusEventHandler;
  onBlur?: React.FocusEventHandler;
};

export function Clickable({
  type = "button",
  interestFor,
  disabled,
  download,
  target = "auto",
  lang,
  command,
  commandFor,
  loading,
  href,
  children,
  onClick,
  onFocus,
  onBlur,
  ...props
}: ClickableProps) {
  const inactive = Boolean(disabled || loading);
  const styleProps = sx([
    styles.root,
    focus.ring,
    Boolean(href) && inactive && styles.ariaDisabled,
    boxStyles(props),
  ]);

  if (href) {
    return (
      <a
        {...accessibilityProps(props)}
        aria-disabled={inactive || undefined}
        {...styleProps}
        data-command={command}
        data-command-for={commandFor}
        data-interest-for={interestFor}
        download={download}
        href={disabled ? undefined : href}
        lang={lang}
        onBlur={onBlur as React.FocusEventHandler<HTMLAnchorElement>}
        onClick={onClick as React.MouseEventHandler<HTMLAnchorElement>}
        onFocus={onFocus as React.FocusEventHandler<HTMLAnchorElement>}
        target={target === "auto" ? undefined : target}
      >
        {children}
      </a>
    );
  }

  return (
    <button
      {...accessibilityProps(props)}
      {...styleProps}
      data-command={command}
      data-command-for={commandFor}
      data-interest-for={interestFor}
      disabled={inactive}
      lang={lang}
      onBlur={onBlur as React.FocusEventHandler<HTMLButtonElement>}
      onClick={onClick as React.MouseEventHandler<HTMLButtonElement>}
      onFocus={onFocus as React.FocusEventHandler<HTMLButtonElement>}
      type={type}
    >
      {children}
    </button>
  );
}
