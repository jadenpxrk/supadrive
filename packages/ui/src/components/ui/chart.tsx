import * as React from "react"
import type {
  DefaultLegendContentProps,
  DefaultTooltipContentProps,
  Legend,
  ResponsiveContainer,
  Tooltip,
  TooltipValueType,
} from "recharts"
import { Legend as RechartsLegend, ResponsiveContainer as RechartsResponsiveContainer, Tooltip as RechartsTooltip } from "recharts"

import * as stylex from "@stylexjs/stylex"

import { sx, type WithSx } from "../../lib/stylex"
import { colors, fonts, radii, shadows, text, weights } from "../../styles/tokens.stylex"

const THEMES = { light: "", dark: ".dark" } as const

const INITIAL_DIMENSION = { width: 320, height: 200 } as const
type TooltipNameType = number | string

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode
    icon?: React.ComponentType
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  )
>

type ChartContextProps = {
  config: ChartConfig
}

type ResponsiveContainerProps = React.ComponentProps<typeof ResponsiveContainer>
type TooltipProps = React.ComponentProps<typeof Tooltip>
type LegendProps = React.ComponentProps<typeof Legend>

/**
 * Recharts renders its own SVG internals, so the rules that reach into them
 * live in the `sds.compat` layer keyed on `[data-slot="chart"]`.
 */
const styles = stylex.create({
  container: {
    position: "relative",
    minHeight: "var(--chart-initial-height)",
    width: "100%",
    display: "flex",
    justifyContent: "center",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
  },
  label: { fontWeight: weights.medium },
  tooltip: {
    display: "grid",
    minWidth: "8rem",
    alignItems: "flex-start",
    gap: "0.375rem",
    borderRadius: radii.lg,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.borderPrimary,
    backgroundColor: colors.bgElevated,
    boxShadow: shadows.l2,
    paddingInline: "0.625rem",
    paddingBlock: "0.375rem",
    fontSize: text.xs,
    lineHeight: text.xsLineHeight,
  },
  stack: { display: "grid", gap: "0.375rem" },
  tooltipRow: { display: "flex", width: "100%", flexWrap: "wrap", alignItems: "stretch", gap: "0.5rem" },
  tooltipRowDot: { alignItems: "center" },
  indicator: { flexShrink: 0, borderRadius: radii.sm },
  indicatorDot: { width: "0.625rem", height: "0.625rem" },
  indicatorLine: { width: "0.25rem" },
  indicatorDashed: {
    width: 0,
    borderWidth: 1,
    borderStyle: "dashed",
    backgroundColor: "transparent",
  },
  indicatorNested: { marginBlock: "0.125rem" },
  tooltipBody: { display: "flex", flex: "1 1 0%", justifyContent: "space-between", lineHeight: 1 },
  tooltipBodyNested: { alignItems: "flex-end" },
  tooltipBodyFlat: { alignItems: "center" },
  muted: { color: colors.mutedForeground },
  value: {
    fontFamily: fonts.mono,
    fontWeight: weights.medium,
    color: colors.foreground,
    fontVariantNumeric: "tabular-nums",
  },
  legend: { display: "flex", alignItems: "center", justifyContent: "center", gap: "1rem" },
  legendTop: { paddingBottom: "0.75rem" },
  legendBottom: { paddingTop: "0.75rem" },
  legendItem: { display: "flex", alignItems: "center", gap: "0.375rem" },
  legendSwatch: { width: "0.5rem", height: "0.5rem", flexShrink: 0, borderRadius: radii.sm },
})

const ChartContext = React.createContext<ChartContextProps | null>(null)

const ChartTooltip = RechartsTooltip
const ChartLegend = RechartsLegend

function useChart() {
  const context = React.use(ChartContext)

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />")
  }

  return context
}

function ChartContainer({
  id,
  className,
  style,
  children,
  config,
  initialDimension = INITIAL_DIMENSION,
  sx: sxProp,
  ...props
}: WithSx<React.ComponentProps<"div">> & {
  config: ChartConfig
  children: ResponsiveContainerProps["children"]
  initialDimension?: {
    width: number
    height: number
  }
}) {
  const uniqueId = React.useId()
  const chartId = `chart-${id ?? uniqueId.replace(/:/g, "")}`
  const contextValue = React.useMemo(() => ({ config }), [config])

  return (
    <ChartContext.Provider value={contextValue}>
      <div
        data-slot="chart"
        data-chart={chartId}
        {...props}
        {...sx([styles.container, sxProp], className, style)}
        style={{ ...style, "--chart-initial-height": `${initialDimension.height}px` } as React.CSSProperties}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsResponsiveContainer
          width="100%"
          height="100%"
          initialDimension={initialDimension}
          style={{ minHeight: `${initialDimension.height}px` } as React.CSSProperties}
        >
          {children}
        </RechartsResponsiveContainer>
      </div>
    </ChartContext.Provider>
  )
}

const ChartStyle = ({ id, config }: { id: string; config: ChartConfig }) => {
  const colorConfig = Object.entries(config).filter(
    ([, config]) => config.theme ?? config.color
  )

  if (!colorConfig.length) {
    return null
  }

  const css = Object.entries(THEMES)
    .map(
      ([theme, prefix]) => `
${prefix} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color =
      itemConfig.theme?.[theme as keyof typeof itemConfig.theme] ??
      itemConfig.color
    return color ? `  --color-${key}: ${color};` : null
  })
  .join("\n")}
}
`
    )
    .join("\n")

  return (
    <style>{css}</style>
  )
}

function ChartTooltipContent({
  active,
  payload,
  className,
  style,
  indicator = "dot",
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  labelClassName,
  formatter,
  color,
  nameKey,
  labelKey,
}: TooltipProps &
  React.ComponentProps<"div"> & {
    hideLabel?: boolean
    hideIndicator?: boolean
    indicator?: "line" | "dot" | "dashed"
    nameKey?: string
    labelKey?: string
  } & Omit<DefaultTooltipContentProps<TooltipValueType, TooltipNameType>, "accessibilityLayer">) {
  const { config } = useChart()

  const tooltipLabel = (() => {
    if (hideLabel || !payload?.length) {
      return null
    }

    const [item] = payload
    const key = `${labelKey ?? item?.dataKey ?? item?.name ?? "value"}`
    const itemConfig = getPayloadConfigFromPayload(config, item, key)
    const value =
      !labelKey && typeof label === "string"
        ? (config[label]?.label ?? label)
        : itemConfig?.label

    if (labelFormatter) {
      return (
        <div {...sx(styles.label, labelClassName)}>{labelFormatter(value, payload)}</div>
      )
    }

    if (!value) {
      return null
    }

    return <div {...sx(styles.label, labelClassName)}>{value}</div>
  })()

  if (!active || !payload?.length) {
    return null
  }

  const nestLabel = payload.length === 1 && indicator !== "dot"
  const tooltipItems: React.ReactNode[] = []
  for (const [index, item] of payload.entries()) {
    if (item.type === "none") {
      continue
    }

    const key = `${nameKey ?? item.name ?? item.dataKey ?? "value"}`
    const itemConfig = getPayloadConfigFromPayload(config, item, key)
    const indicatorColor = color ?? item.payload?.fill ?? item.color

    tooltipItems.push(
      <div
        key={`${item.dataKey ?? key}`}
        {...sx([styles.tooltipRow, indicator === "dot" && styles.tooltipRowDot])}
      >
        {formatter && item?.value !== undefined && item.name ? (
          formatter(item.value, item.name, item, index, item.payload)
        ) : (
          <>
            {itemConfig?.icon ? (
              <itemConfig.icon />
            ) : (
              !hideIndicator && (
                <div
                  {...sx([
                    styles.indicator,
                    indicator === "dot" && styles.indicatorDot,
                    indicator === "line" && styles.indicatorLine,
                    indicator === "dashed" && styles.indicatorDashed,
                    nestLabel && indicator === "dashed" && styles.indicatorNested,
                  ])}
                  style={
                    {
                      backgroundColor: indicator === "dashed" ? undefined : indicatorColor,
                      borderColor: indicatorColor,
                      "--color-bg": indicatorColor,
                      "--color-border": indicatorColor,
                    } as React.CSSProperties
                  }
                />
              )
            )}
            <div
              {...sx([
                styles.tooltipBody,
                nestLabel ? styles.tooltipBodyNested : styles.tooltipBodyFlat,
              ])}
            >
              <div {...sx(styles.stack)}>
                {nestLabel ? tooltipLabel : null}
                <span {...sx(styles.muted)}>
                  {itemConfig?.label ?? item.name}
                </span>
              </div>
              {item.value != null && (
                <span {...sx(styles.value)}>
                  {typeof item.value === "number"
                    ? item.value.toLocaleString()
                    : String(item.value)}
                </span>
              )}
            </div>
          </>
        )}
      </div>
    )
  }

  return (
    <div
      {...sx(styles.tooltip, className, style)}
    >
      {!nestLabel ? tooltipLabel : null}
      <div {...sx(styles.stack)}>{tooltipItems}</div>
    </div>
  )
}

function ChartLegendContent({
  className,
  hideIcon = false,
  payload,
  verticalAlign = "bottom",
  nameKey,
}: React.ComponentProps<"div"> & {
  hideIcon?: boolean
  nameKey?: string
} & DefaultLegendContentProps) {
  const { config } = useChart()

  if (!payload?.length) {
    return null
  }

  const legendItems: React.ReactNode[] = []
  for (const item of payload) {
    if (item.type === "none") {
      continue
    }

    const key = `${nameKey ?? item.dataKey ?? "value"}`
    const itemConfig = getPayloadConfigFromPayload(config, item, key)

    legendItems.push(
      <div
        key={`${item.dataKey ?? key}`}
        {...sx(styles.legendItem)}
      >
        {itemConfig?.icon && !hideIcon ? (
          <itemConfig.icon />
        ) : (
          <div
            {...sx(styles.legendSwatch)}
            style={{
              backgroundColor: item.color,
            }}
          />
        )}
        {itemConfig?.label}
      </div>
    )
  }

  return (
    <div
      {...sx(
        [styles.legend, verticalAlign === "top" ? styles.legendTop : styles.legendBottom],
        className
      )}
    >
      {legendItems}
    </div>
  )
}

function getPayloadConfigFromPayload(
  config: ChartConfig,
  payload: unknown,
  key: string
) {
  if (typeof payload !== "object" || payload === null) {
    return undefined
  }

  const payloadPayload =
    "payload" in payload &&
    typeof payload.payload === "object" &&
    payload.payload !== null
      ? payload.payload
      : undefined

  let configLabelKey: string = key

  if (
    key in payload &&
    typeof payload[key as keyof typeof payload] === "string"
  ) {
    configLabelKey = payload[key as keyof typeof payload] as string
  } else if (
    payloadPayload &&
    key in payloadPayload &&
    typeof payloadPayload[key as keyof typeof payloadPayload] === "string"
  ) {
    configLabelKey = payloadPayload[
      key as keyof typeof payloadPayload
    ] as string
  }

  return configLabelKey in config ? config[configLabelKey] : config[key]
}

export {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
}
