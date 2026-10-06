import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "./badge";

const meta = {
  title: "UI/Badge",
  component: Badge,
  tags: ["autodocs"],
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
      <Badge>Default</Badge>
      <Badge variant="secondary">Secondary</Badge>
      <Badge variant="outline">Outline</Badge>
      <Badge variant="tonal">Tonal</Badge>
      <Badge variant="purple">Purple</Badge>
      <Badge variant="destructive">Destructive</Badge>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}
    >
      {(["xs", "sm", "default", "lg"] as const).map((size) => (
        <Badge key={size} size={size} variant="tonal">
          {size}
        </Badge>
      ))}
    </div>
  ),
};

export const Radius: Story = {
  render: () => (
    <div
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}
    >
      {(["none", "sm", "default", "md", "lg", "full"] as const).map(
        (radius) => (
          <Badge key={radius} radius={radius} variant="tonal">
            {radius}
          </Badge>
        ),
      )}
    </div>
  ),
};
