import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "./hover-card";

const meta = {
  title: "UI/HoverCard",
  component: HoverCard,
  tags: ["autodocs"]
} satisfies Meta<typeof HoverCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <HoverCard>
      <HoverCardTrigger render={<Button variant="outline" />}>
        Hover card
      </HoverCardTrigger>
      <HoverCardContent side="bottom" sideOffset={8} style={{ maxWidth: "16rem" }}>
        Preview content for a linked object.
      </HoverCardContent>
    </HoverCard>
  )
};
