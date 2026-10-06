"use client"

import * as React from "react"
import useEmblaCarousel, {
  type UseEmblaCarouselType,
} from "embla-carousel-react"

import * as stylex from "@stylexjs/stylex"

import { sx, type SxProp, type WithSx } from "../../lib/stylex"
import { Button } from "./button"
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react"

type CarouselApi = UseEmblaCarouselType[1]
type UseCarouselParameters = Parameters<typeof useEmblaCarousel>
type CarouselOptions = UseCarouselParameters[0]
type CarouselPlugin = UseCarouselParameters[1]

type CarouselProps = {
  opts?: CarouselOptions
  plugins?: CarouselPlugin
  orientation?: "horizontal" | "vertical"
  setApi?: (api: CarouselApi) => void
}

type CarouselContextProps = {
  carouselRef: ReturnType<typeof useEmblaCarousel>[0]
  api: ReturnType<typeof useEmblaCarousel>[1]
  scrollPrev: () => void
  scrollNext: () => void
  canScrollPrev: boolean
  canScrollNext: boolean
} & CarouselProps

const styles = stylex.create({
  root: { position: "relative" },
  viewport: { overflow: "hidden" },
  track: { display: "flex" },
  trackHorizontal: { marginInlineStart: "-1rem" },
  trackVertical: { marginTop: "-1rem", flexDirection: "column" },
  item: { minWidth: 0, flexBasis: "100%", flexShrink: 0 },
  itemHorizontal: { paddingInlineStart: "1rem" },
  itemVertical: { paddingTop: "1rem" },
  control: { position: "absolute", borderRadius: "9999px" },
  prevHorizontal: { insetInlineStart: "-3rem", top: "50%", transform: "translateY(-50%)" },
  prevVertical: { top: "-3rem", insetInlineStart: "50%", transform: "translateX(-50%) rotate(90deg)" },
  nextHorizontal: { insetInlineEnd: "-3rem", top: "50%", transform: "translateY(-50%)" },
  nextVertical: { bottom: "3rem", insetInlineStart: "50%", transform: "translateX(-50%) rotate(90deg)" },
})

const CarouselContext = React.createContext<CarouselContextProps | null>(null)

function useCarousel() {
  const context = React.use(CarouselContext)

  if (!context) {
    throw new Error("useCarousel must be used within a <Carousel />")
  }

  return context
}

function Carousel({
  orientation = "horizontal",
  opts,
  setApi,
  plugins,
  className,
  children,
  sx: sxProp,
  style,
  ...props
}: WithSx<React.ComponentProps<"section">> & CarouselProps) {
  const [carouselRef, api] = useEmblaCarousel(
    {
      ...opts,
      axis: orientation === "horizontal" ? "x" : "y",
    },
    plugins
  )
  const scrollState = React.useSyncExternalStore(
    React.useCallback(
      (onStoreChange) => {
        if (!api) return () => undefined
        setApi?.(api)
        api.on("reInit", onStoreChange)
        api.on("select", onStoreChange)
        return () => {
          api.off("reInit", onStoreChange)
          api.off("select", onStoreChange)
        }
      },
      [api, setApi]
    ),
    React.useCallback(() => `${api?.canScrollPrev() ? 1 : 0}:${api?.canScrollNext() ? 1 : 0}`, [api]),
    () => "0:0"
  )
  const [canScrollPrevState, canScrollNextState] = scrollState.split(":")
  const canScrollPrev = canScrollPrevState === "1"
  const canScrollNext = canScrollNextState === "1"

  const scrollPrev = React.useCallback(() => {
    api?.scrollPrev()
  }, [api])

  const scrollNext = React.useCallback(() => {
    api?.scrollNext()
  }, [api])

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      scrollPrev()
    } else if (event.key === "ArrowRight") {
      event.preventDefault()
      scrollNext()
    }
  }

  const contextValue = React.useMemo<CarouselContextProps>(
    () => ({
      carouselRef,
      api,
      opts,
      orientation: orientation || (opts?.axis === "y" ? "vertical" : "horizontal"),
      scrollPrev,
      scrollNext,
      canScrollPrev,
      canScrollNext,
    }),
    [api, canScrollNext, canScrollPrev, carouselRef, opts, orientation, scrollNext, scrollPrev]
  )

  return (
    <CarouselContext.Provider value={contextValue}>
      <section
        onKeyDownCapture={handleKeyDown}
        aria-roledescription="carousel"
        data-slot="carousel"
        {...props}
        {...sx([styles.root, sxProp], className, style)}
      >
        {children}
      </section>
    </CarouselContext.Provider>
  )
}

function CarouselContent({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"div">>) {
  const { carouselRef, orientation } = useCarousel()

  return (
    <div ref={carouselRef} {...sx(styles.viewport)} data-slot="carousel-content">
      <div
        {...props}
        {...sx([
            styles.track,
            orientation === "horizontal" ? styles.trackHorizontal : styles.trackVertical,
            sxProp,
          ], className, style)}
      />
    </div>
  )
}

function CarouselItem({ className, sx: sxProp, style, ...props }: WithSx<React.ComponentProps<"section">>) {
  const { orientation } = useCarousel()

  return (
    <section
      aria-roledescription="slide"
      data-slot="carousel-item"
      {...props}
      {...sx([
          styles.item,
          orientation === "horizontal" ? styles.itemHorizontal : styles.itemVertical,
          sxProp,
        ], className, style)}
    />
  )
}

function CarouselPrevious({
  className,
  variant = "outline",
  size = "icon-sm",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { orientation, scrollPrev, canScrollPrev } = useCarousel()

  return (
    <Button
      data-slot="carousel-previous"
      aria-label="Previous slide"
      variant={variant}
      size={size}
      className={className}
      disabled={!canScrollPrev}
      onClick={scrollPrev}
      {...props}
      sx={[
        styles.control,
        orientation === "horizontal" ? styles.prevHorizontal : styles.prevVertical,
        sxProp,
      ] as SxProp}
    >
      <IconChevronLeft />
    </Button>
  )
}

function CarouselNext({
  className,
  variant = "outline",
  size = "icon-sm",
  sx: sxProp,
  ...props
}: React.ComponentProps<typeof Button>) {
  const { orientation, scrollNext, canScrollNext } = useCarousel()

  return (
    <Button
      data-slot="carousel-next"
      aria-label="Next slide"
      variant={variant}
      size={size}
      className={className}
      disabled={!canScrollNext}
      onClick={scrollNext}
      {...props}
      sx={[
        styles.control,
        orientation === "horizontal" ? styles.nextHorizontal : styles.nextVertical,
        sxProp,
      ] as SxProp}
    >
      <IconChevronRight />
    </Button>
  )
}

export {
  type CarouselApi,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
  useCarousel,
}
