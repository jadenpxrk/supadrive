import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Group, GroupSeparator, GroupText } from "./group";
import { Input } from "./input";

const meta = {
  title: "UI/Group",
  component: Group,
  tags: ["autodocs"],
} satisfies Meta<typeof Group>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Horizontal: Story = {
  render: () => (
    <Group>
      <Button variant="outline">Left</Button>
      <Button variant="outline">Right</Button>
    </Group>
  ),
};

export const Vertical: Story = {
  render: () => (
    <Group orientation="vertical">
      <Button variant="outline">Top</Button>
      <Button variant="outline">Middle</Button>
      <Button variant="outline">Bottom</Button>
    </Group>
  ),
};

export const WithInput: Story = {
  render: () => (
    <Group>
      <GroupText>https://</GroupText>
      <Input defaultValue="example.com" />
      <Button variant="outline">Go</Button>
    </Group>
  ),
};

export const WithSeparator: Story = {
  render: () => (
    <Group>
      <Button variant="outline">Save</Button>
      <GroupSeparator />
      <Button variant="outline">Discard</Button>
    </Group>
  ),
};
