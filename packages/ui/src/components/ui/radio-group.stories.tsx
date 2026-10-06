import type { Meta, StoryObj } from "@storybook/react-vite";
import { Label } from "./label";
import { RadioGroup, RadioGroupItem } from "./radio-group";

const meta = {
  title: "UI/RadioGroup",
  component: RadioGroup,
  tags: ["autodocs"]
} satisfies Meta<typeof RadioGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <RadioGroup defaultValue="memory">
      <Label htmlFor="radio-memory">
        <RadioGroupItem id="radio-memory" value="memory" />
        Memory
      </Label>
      <Label htmlFor="radio-queue">
        <RadioGroupItem id="radio-queue" value="queue" />
        Queue
      </Label>
    </RadioGroup>
  )
};
