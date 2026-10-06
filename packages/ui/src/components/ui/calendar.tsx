import * as React from "react";
import {
  DayPicker,
  getDefaultClassNames,
  type DayButton,
  type Locale,
} from "react-day-picker";
import * as stylex from "@stylexjs/stylex";
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronDown,
} from "@tabler/icons-react";

import { cls, sx } from "../../lib/stylex";
import { buttonVariants, type ButtonVariantProps } from "./button-variants";
import { breakpoints, colors, fonts, radii, text, weights } from "../../styles/tokens.stylex";

/**
 * react-day-picker takes class-name strings, so every rule here is resolved
 * with `cls`. Selector-dependent rules (`:has([aria-selected])`, range edge
 * rounding) live in the `sds.compat` layer, keyed on `[data-slot="calendar"]`.
 */
const styles = stylex.create({
  root: { position: "relative", padding: "0.75rem", "--cell-size": "2rem" },
  months: { display: "flex", flexDirection: { default: "column", [breakpoints.sm]: "row" }, gap: "1rem" },
  month: { display: "flex", flexDirection: "column", gap: "1rem" },
  nav: {
    position: "absolute",
    top: 0,
    zIndex: 1,
    display: "flex",
    width: "100%",
    alignItems: "center",
    justifyContent: "space-between",
  },
  navButton: {
    position: "relative",
    zIndex: 10,
    width: "1.75rem",
    height: "1.75rem",
    backgroundColor: { default: "transparent", ":hover": colors.tintSecondary },
    color: { default: null, ":hover": colors.textPrimary },
    padding: 0,
    userSelect: "none",
  },
  monthCaption: {
    position: "relative",
    zIndex: 2,
    marginInline: "var(--cell-size)",
    display: "flex",
    height: "var(--cell-size)",
    alignItems: "center",
    justifyContent: "center",
    paddingInline: "0.25rem",
  },
  dropdowns: {
    display: "flex",
    height: "var(--cell-size)",
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.375rem",
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
    fontWeight: weights.medium,
  },
  dropdownRoot: { position: "relative", borderRadius: radii.lg },
  dropdown: { position: "absolute", inset: 0, backgroundColor: colors.popover, opacity: 0 },
  captionLabel: { color: colors.textPrimary, fontWeight: weights.medium, userSelect: "none" },
  captionLabelPlain: { fontSize: text.sm, lineHeight: text.smLineHeight },
  captionLabelDropdown: {
    display: "flex",
    alignItems: "center",
    gap: "0.25rem",
    borderRadius: radii.lg,
    fontSize: text.sm,
    lineHeight: text.smLineHeight,
  },
  monthGrid: { width: "100%", borderCollapse: "collapse" },
  weekdays: { display: "flex" },
  weekday: {
    display: "flex",
    width: "var(--cell-size)",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
    fontWeight: weights.normal,
    color: colors.textSecondary,
    userSelect: "none",
  },
  week: { marginTop: "0.25rem", display: "flex", width: "100%" },
  weekNumberHeader: { width: "var(--cell-size)", userSelect: "none" },
  weekNumber: { color: colors.mutedForeground, userSelect: "none" },
  weekNumberCell: {
    display: "flex",
    width: "var(--cell-size)",
    height: "var(--cell-size)",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
  },
  day: {
    position: "relative",
    display: "inline-flex",
    width: "var(--cell-size)",
    height: "var(--cell-size)",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.lg,
    padding: 0,
    textAlign: "center",
    color: { default: colors.textPrimary, ":hover": colors.textPrimary },
    userSelect: "none",
    backgroundColor: { default: null, ":hover": colors.tintSecondary },
  },
  rangeStart: {
    position: "relative",
    isolation: "isolate",
    zIndex: 0,
    borderStartStartRadius: radii.lg,
    borderEndStartRadius: radii.lg,
    borderStartEndRadius: 0,
    borderEndEndRadius: 0,
    backgroundColor: colors.tintSecondary,
  },
  rangeMiddle: { borderRadius: 0, backgroundColor: colors.tintSecondary },
  rangeEnd: {
    position: "relative",
    isolation: "isolate",
    zIndex: 0,
    borderStartStartRadius: 0,
    borderEndStartRadius: 0,
    borderStartEndRadius: radii.lg,
    borderEndEndRadius: radii.lg,
    backgroundColor: colors.tintSecondary,
  },
  selected: { backgroundColor: colors.tintSecondary, color: colors.textPrimary },
  today: { borderRadius: radii.lg, backgroundColor: colors.tintTertiary, color: colors.textPrimary },
  outside: { color: colors.textSecondary, opacity: 0.5 },
  disabled: { color: colors.textSecondary, opacity: 0.5 },
  hidden: { visibility: "hidden" },

  chevron: { width: "1rem", height: "1rem" },

  /**
   * Range rounding and the selected fill are driven by react-day-picker's
   * `modifiers`, which `CalendarDayButton` already receives, rather than by
   * `[data-range-*]` attribute selectors.
   */
  dayButtonRangeStart: {
    borderStartStartRadius: radii.lg,
    borderEndStartRadius: radii.lg,
    borderStartEndRadius: 0,
    borderEndEndRadius: 0,
  },
  dayButtonRangeMiddle: { borderRadius: 0 },
  dayButtonRangeEnd: {
    borderStartStartRadius: 0,
    borderEndStartRadius: 0,
    borderStartEndRadius: radii.lg,
    borderEndEndRadius: radii.lg,
  },
  dayButtonSelected: {
    backgroundColor: colors.tintSecondary,
    color: colors.textPrimary,
  },
  dayButton: {
    position: "relative",
    isolation: "isolate",
    zIndex: 10,
    display: "flex",
    width: "var(--cell-size)",
    height: "var(--cell-size)",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 0,
    borderRadius: radii.lg,
    backgroundColor: { default: "transparent", ":hover": "transparent" },
    padding: 0,
    fontSize: text.sm,
    lineHeight: 1,
    fontFamily: fonts.sans,
    fontWeight: weights.normal,
    color: { default: "inherit", ":hover": colors.textPrimary },
    outline: "none",
  },
});

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "ghost",
  locale,
  formatters,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  buttonVariant?: ButtonVariantProps["variant"];
}) {
  const defaultClassNames = getDefaultClassNames();

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cls(styles.root, className)}
      captionLayout={captionLayout}
      locale={locale}
      formatters={{
        formatMonthDropdown: (date) =>
          date.toLocaleString(locale?.code, { month: "short" }),
        ...formatters,
      }}
      classNames={{
        root: defaultClassNames.root,
        months: cls(styles.months, defaultClassNames.months),
        month: cls(styles.month, defaultClassNames.month),
        nav: cls(styles.nav, defaultClassNames.nav),
        button_previous: cls(
          [buttonVariants({ variant: buttonVariant }), styles.navButton],
          defaultClassNames.button_previous,
        ),
        button_next: cls(
          [buttonVariants({ variant: buttonVariant }), styles.navButton],
          defaultClassNames.button_next,
        ),
        month_caption: cls(styles.monthCaption, defaultClassNames.month_caption),
        dropdowns: cls(styles.dropdowns, defaultClassNames.dropdowns),
        dropdown_root: cls(styles.dropdownRoot, defaultClassNames.dropdown_root),
        dropdown: cls(styles.dropdown, defaultClassNames.dropdown),
        caption_label: cls(
          [
            styles.captionLabel,
            captionLayout === "label" ? styles.captionLabelPlain : styles.captionLabelDropdown,
          ],
          defaultClassNames.caption_label,
        ),
        month_grid: cls(styles.monthGrid, defaultClassNames.month_grid),
        weekdays: cls(styles.weekdays, defaultClassNames.weekdays),
        weekday: cls(styles.weekday, defaultClassNames.weekday),
        week: cls(styles.week, defaultClassNames.week),
        week_number_header: cls(styles.weekNumberHeader, defaultClassNames.week_number_header),
        week_number: cls(styles.weekNumber, defaultClassNames.week_number),
        day: cls(styles.day, defaultClassNames.day),
        range_start: cls(styles.rangeStart, defaultClassNames.range_start),
        range_middle: cls(styles.rangeMiddle, defaultClassNames.range_middle),
        range_end: cls(styles.rangeEnd, defaultClassNames.range_end),
        selected: cls(styles.selected, defaultClassNames.selected),
        today: cls(styles.today, defaultClassNames.today),
        outside: cls(styles.outside, defaultClassNames.outside),
        disabled: cls(styles.disabled, defaultClassNames.disabled),
        hidden: cls(styles.hidden, defaultClassNames.hidden),
        ...classNames,
      }}
      components={{
        Root: ({ className: rootClassName, rootRef, ...rootProps }) => {
          return (
            <div
              data-slot="calendar"
              data-week-number={props.showWeekNumber ? "" : undefined}
              ref={rootRef}
              className={rootClassName}
              {...rootProps}
            />
          );
        },
        Chevron: ({ className: chevronClassName, orientation, ...chevronProps }) => {
          const chevron = sx(styles.chevron, chevronClassName);

          if (orientation === "left") {
            return <IconChevronLeft {...chevron} {...chevronProps} />;
          }

          if (orientation === "right") {
            return <IconChevronRight {...chevron} {...chevronProps} />;
          }

          return <IconChevronDown {...chevron} {...chevronProps} />;
        },
        DayButton: ({ ...dayProps }) => (
          <CalendarDayButton {...(locale ? { locale } : {})} {...dayProps} />
        ),
        WeekNumber: ({ children, ...weekProps }) => {
          return (
            <td {...weekProps}>
              <div {...sx(styles.weekNumberCell)}>{children}</div>
            </td>
          );
        },
        ...components,
      }}
      {...props}
    />
  );
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  locale,
  ...props
}: React.ComponentProps<typeof DayButton> & { locale?: Partial<Locale> }) {
  const defaultClassNames = getDefaultClassNames();

  const focusRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      if (modifiers.focused) node?.focus();
    },
    [modifiers.focused],
  );

  return (
    <button
      ref={focusRef}
      data-day={day.date.toLocaleDateString(locale?.code)}
      data-selected-single={
        modifiers.selected &&
        !modifiers.range_start &&
        !modifiers.range_end &&
        !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      className={cls(
        [
          styles.dayButton,
          modifiers.selected && styles.dayButtonSelected,
          modifiers.range_start && styles.dayButtonRangeStart,
          modifiers.range_middle && styles.dayButtonRangeMiddle,
          modifiers.range_end && styles.dayButtonRangeEnd,
        ],
        `${defaultClassNames.day_button} ${className ?? ""}`,
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
