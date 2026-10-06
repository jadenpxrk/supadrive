import type { Meta, StoryObj } from "@storybook/react-vite";
import { Textarea } from "./textarea";

const meta = {
  title: "UI/Textarea",
  component: Textarea,
  tags: ["autodocs"],
  args: {
    placeholder: "Add notes"
  }
} satisfies Meta<typeof Textarea>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithValue: Story = {
  args: {
    defaultValue: "A short placeholder note."
  }
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem", maxWidth: "20rem" }}>
      {(["xs", "sm", "default", "lg"] as const).map((size) => (
        <Textarea key={size} size={size} placeholder={`Add notes (${size})`} />
      ))}
    </div>
  )
};
