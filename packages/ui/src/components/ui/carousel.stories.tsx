import type { Meta, StoryObj } from "@storybook/react-vite";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "./carousel";

const meta = {
  title: "UI/Carousel",
  component: Carousel,
  tags: ["autodocs"]
} satisfies Meta<typeof Carousel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div style={{ width: "100%", maxWidth: "28rem", paddingInline: "3rem" }}>
      <Carousel>
        <CarouselContent>
          {[1, 2, 3].map((item) => (
            <CarouselItem key={item}>
              <div
                style={{
                  display: "grid",
                  height: "8rem",
                  placeItems: "center",
                  borderRadius: "0.5rem",
                  border: "1px solid rgb(var(--border-secondary))",
                  backgroundColor: "rgb(var(--tint-secondary))",
                  fontSize: "1.5rem",
                  fontWeight: 500,
                }}
              >
                {item}
              </div>
            </CarouselItem>
          ))}
        </CarouselContent>
        <CarouselPrevious />
        <CarouselNext />
      </Carousel>
    </div>
  )
};
