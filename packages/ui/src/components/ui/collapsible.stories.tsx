import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

const meta = {
  title: "UI/Collapsible",
  component: Collapsible,
  tags: ["autodocs"]
} satisfies Meta<typeof Collapsible>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Collapsible defaultOpen>
      <CollapsibleTrigger render={<Button variant="outline" />}>Toggle content</CollapsibleTrigger>
      <CollapsibleContent>Hidden details appear here.</CollapsibleContent>
    </Collapsible>
  )
};
