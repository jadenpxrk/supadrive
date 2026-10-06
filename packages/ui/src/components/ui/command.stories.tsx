import type { Meta, StoryObj } from "@storybook/react-vite";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "./command";

const meta = {
  title: "UI/Command",
  component: Command,
  tags: ["autodocs"]
} satisfies Meta<typeof Command>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Command inline={false}>
      <CommandInput placeholder="Search actions" />
      <CommandList inline={false}>
        <CommandEmpty>No results</CommandEmpty>
        <CommandGroup heading="Actions">
          <CommandItem>Open memory</CommandItem>
          <CommandSeparator />
          <CommandItem>Create routine</CommandItem>
          <CommandSeparator />
          <CommandItem>Start journal</CommandItem>
          <CommandSeparator />
          <CommandItem>Review settings</CommandItem>
          <CommandSeparator />
          <CommandItem>Export archive</CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  )
};
