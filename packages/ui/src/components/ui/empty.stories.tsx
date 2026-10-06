import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "./empty";

const meta = {
  title: "UI/Empty",
  component: Empty,
  tags: ["autodocs"]
} satisfies Meta<typeof Empty>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No routines</EmptyTitle>
        <EmptyDescription>Create a routine to prepare recurring work.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent><Button size="sm">Create routine</Button></EmptyContent>
    </Empty>
  )
};
