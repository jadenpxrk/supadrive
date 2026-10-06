import type { Meta, StoryObj } from "@storybook/react-vite";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "./item";

const meta = {
  title: "UI/Item",
  component: Item,
  tags: ["autodocs"]
} satisfies Meta<typeof Item>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <ItemGroup>
      <Item>
        <ItemContent>
          <ItemTitle>Inbox item</ItemTitle>
          <ItemDescription>Context update waiting for review.</ItemDescription>
        </ItemContent>
      </Item>
    </ItemGroup>
  )
};
