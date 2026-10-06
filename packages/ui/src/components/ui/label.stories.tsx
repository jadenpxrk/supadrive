import type { Meta, StoryObj } from "@storybook/react-vite";
import { Input } from "./input";
import { Label } from "./label";

const meta = {
  title: "UI/Label",
  component: Label,
  tags: ["autodocs"]
} satisfies Meta<typeof Label>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div style={{ display: "grid", width: "16rem", gap: "0.5rem" }}>
      <Label htmlFor="label-story-input">Label</Label>
      <Input id="label-story-input" placeholder="Labeled input" />
    </div>
  )
};
