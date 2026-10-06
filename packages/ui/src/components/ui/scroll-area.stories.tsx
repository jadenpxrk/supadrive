import type { Meta, StoryObj } from "@storybook/react-vite";
import { ScrollArea } from "./scroll-area";

const meta = {
  title: "UI/ScrollArea",
  component: ScrollArea,
  tags: ["autodocs"]
} satisfies Meta<typeof ScrollArea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <ScrollArea style={{ height: "16rem", width: "20rem" }}>
      {Array.from({ length: 30 }, (_, index) => <div key={index}>Row {index + 1}</div>)}
    </ScrollArea>
  )
};
