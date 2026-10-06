import type { Meta, StoryObj } from "@storybook/react-vite";
import { NativeSelect, NativeSelectOption } from "./native-select";

const meta = {
  title: "UI/NativeSelect",
  component: NativeSelect,
  tags: ["autodocs"]
} satisfies Meta<typeof NativeSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <NativeSelect defaultValue="memory">
      <NativeSelectOption value="memory">Memory</NativeSelectOption>
      <NativeSelectOption value="queue">Queue</NativeSelectOption>
      <NativeSelectOption value="routine">Routine</NativeSelectOption>
    </NativeSelect>
  )
};
