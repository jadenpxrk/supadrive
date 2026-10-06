import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from "./context-menu";

const meta = {
  title: "UI/ContextMenu",
  component: ContextMenu,
  tags: ["autodocs"]
} satisfies Meta<typeof ContextMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <ContextMenu>
      <ContextMenuTrigger style={{ display: "grid", height: "8rem", width: "24rem", placeItems: "center", borderRadius: "0.5rem", borderWidth: "1px", borderStyle: "solid", borderColor: "rgb(var(--border-secondary))" }}>
        Right click
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuGroup>
          <ContextMenuLabel>Actions</ContextMenuLabel>
          <ContextMenuItem>Open</ContextMenuItem>
          <ContextMenuItem>Duplicate</ContextMenuItem>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive">Delete</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "flex", gap: "0.25rem" }}>
      {(["sm", "default", "lg"] as const).map((size) => (
        <ContextMenu key={size}>
          <ContextMenuTrigger style={{ display: "grid", height: "8rem", width: "24rem", placeItems: "center", borderRadius: "0.5rem", borderWidth: "1px", borderStyle: "solid", borderColor: "rgb(var(--border-secondary))" }}>
            {size}
          </ContextMenuTrigger>
          <ContextMenuContent size={size}>
            <ContextMenuGroup>
              <ContextMenuLabel>Actions</ContextMenuLabel>
              <ContextMenuItem>Open</ContextMenuItem>
              <ContextMenuItem>Duplicate</ContextMenuItem>
            </ContextMenuGroup>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive">Delete</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </div>
  )
};
