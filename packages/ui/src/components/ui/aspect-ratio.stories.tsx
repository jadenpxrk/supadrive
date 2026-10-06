import type { Meta, StoryObj } from "@storybook/react-vite";
import { AspectRatio } from "./aspect-ratio";

const meta = {
  title: "UI/AspectRatio",
  component: AspectRatio,
  tags: ["autodocs"]
} satisfies Meta<typeof AspectRatio>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    ratio: 16 / 9
  },
  render: (args) => (
    <div style={{ maxWidth: "28rem" }}>
      <AspectRatio {...args}>
        <div style={{ display: "grid", height: "100%", placeItems: "center", borderRadius: "0.5rem", backgroundColor: "rgb(var(--tint-secondary))", color: "rgb(var(--text-secondary))" }}>16:9</div>
      </AspectRatio>
    </div>
  )
};
