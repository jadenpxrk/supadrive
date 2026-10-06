import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconFolder } from "@tabler/icons-react";
import { Button } from "./button";

const meta = {
  title: "UI/Button",
  component: Button,
  tags: ["autodocs"],
  args: {
    children: "Button",
  },
} satisfies Meta<typeof Button>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Secondary: Story = {
  args: {
    variant: "secondary",
    children: "Secondary",
  },
};

export const Outline: Story = {
  args: {
    variant: "outline",
    children: "Outline",
  },
};

export const Ghost: Story = {
  args: {
    variant: "ghost",
    children: "Ghost",
  },
};

export const Quiet: Story = {
  args: {
    variant: "quiet",
    children: "Quiet",
  },
};

export const Neutral: Story = {
  args: {
    variant: "neutral",
    children: "Add repo",
  },
};

export const Destructive: Story = {
  args: {
    variant: "destructive",
    children: "Delete",
  },
};

export const Inline: Story = {
  render: () => (
    <Button variant="inline">
      <IconFolder />
      <span>Open item</span>
    </Button>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div
      style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}
    >
      {(["xs", "sm", "default", "lg"] as const).map((size) => (
        <Button key={size} size={size}>
          {size}
        </Button>
      ))}
    </div>
  ),
};

export const IconSizes: Story = {
  render: () => (
    <div
      style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}
    >
      {(
        [
          "icon-3xs",
          "icon-2xs",
          "icon-xs",
          "icon-sm",
          "icon",
          "icon-lg",
        ] as const
      ).map((size) => (
        <Button key={size} size={size} variant="ghost" aria-label={size}>
          <IconFolder />
        </Button>
      ))}
    </div>
  ),
};

export const Radius: Story = {
  render: () => (
    <div
      style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}
    >
      {(["none", "sm", "md", "lg", "full"] as const).map((radius) => (
        <Button key={radius} variant="outline" radius={radius}>
          {radius}
        </Button>
      ))}
    </div>
  ),
};
