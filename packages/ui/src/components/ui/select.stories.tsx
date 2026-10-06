import type { Meta, StoryObj } from "@storybook/react-vite";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "./select";

const meta = {
  title: "UI/Select",
  component: Select,
  tags: ["autodocs"]
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Select defaultValue="queue">
      <SelectTrigger>
        <SelectValue placeholder="Choose a view" />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>Views</SelectLabel>
          <SelectItem value="memory">Memory</SelectItem>
          <SelectItem value="insights">Insights</SelectItem>
          <SelectSeparator />
          <SelectItem value="queue">Queue</SelectItem>
          <SelectSeparator />
          <SelectItem value="routine">Routine</SelectItem>
          <SelectSeparator />
          <SelectItem value="journal">Journal</SelectItem>
          <SelectSeparator />
          <SelectItem value="contacts">Contacts</SelectItem>
          <SelectSeparator />
          <SelectItem disabled value="disabled">Disabled view</SelectItem>
        </SelectGroup>
      </SelectContent>
    </Select>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem" }}>
      {(["sm", "default", "lg"] as const).map((size) => (
        <Select key={size} defaultValue="queue">
          <SelectTrigger size={size}>
            <SelectValue placeholder="Choose a view" />
          </SelectTrigger>
          <SelectContent size={size}>
            <SelectGroup>
              <SelectLabel>Views</SelectLabel>
              <SelectItem value="memory">Memory</SelectItem>
              <SelectItem value="insights">Insights</SelectItem>
              <SelectSeparator />
              <SelectItem value="queue">Queue</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      ))}
    </div>
  )
};

export const Radius: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem" }}>
      {(["none", "sm", "md", "lg", "full"] as const).map((radius) => (
        <Select key={radius} defaultValue="queue">
          <SelectTrigger radius={radius}>
            <SelectValue placeholder="Choose a view" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>Views</SelectLabel>
              <SelectItem value="memory">Memory</SelectItem>
              <SelectItem value="queue">Queue</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      ))}
    </div>
  )
};
