import type { Meta, StoryObj } from "@storybook/react-vite";
import { Input } from "./input";

const meta = {
  title: "UI/Input",
  component: Input,
  tags: ["autodocs"],
  args: {
    placeholder: "Search Sho"
  }
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Disabled: Story = {
  args: {
    disabled: true,
    value: "Disabled"
  }
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem", maxWidth: "20rem" }}>
      {(["xs", "sm", "default", "lg"] as const).map((size) => (
        <Input key={size} size={size} placeholder={`Search Sho (${size})`} />
      ))}
    </div>
  )
};
