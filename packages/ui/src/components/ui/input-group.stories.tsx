import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconSearch } from "@tabler/icons-react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "./input-group";

const meta = {
  title: "UI/InputGroup",
  component: InputGroup,
  tags: ["autodocs"]
} satisfies Meta<typeof InputGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <InputGroup>
      <InputGroupAddon>@</InputGroupAddon>
      <InputGroupInput placeholder="workspace" />
      <InputGroupButton size="icon-xs" aria-label="Search workspace">
        <IconSearch />
      </InputGroupButton>
    </InputGroup>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem", maxWidth: "20rem" }}>
      {(["xs", "sm", "default", "lg"] as const).map((size) => (
        <InputGroup key={size} size={size}>
          <InputGroupAddon>@</InputGroupAddon>
          <InputGroupInput size={size} placeholder={`workspace-${size}`} />
          <InputGroupButton size={size === "xs" ? "icon-xs" : "icon-sm"} aria-label={`Search ${size} workspace`}>
            <IconSearch />
          </InputGroupButton>
        </InputGroup>
      ))}
    </div>
  )
};
