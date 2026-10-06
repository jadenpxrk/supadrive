import type { Meta, StoryObj } from "@storybook/react-vite";
import { Separator } from "./separator";

const meta = {
  title: "UI/Separator",
  component: Separator,
  tags: ["autodocs"]
} satisfies Meta<typeof Separator>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "1rem", maxWidth: "20rem", color: "rgb(var(--text-primary))", fontSize: "0.8125rem", lineHeight: "1.125rem" }}>
      <span>Account</span>
      <Separator />
      <span style={{ color: "rgb(var(--text-secondary))" }}>Manage billing, team access, and workspace settings.</span>
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", height: "1.75rem" }}>
        <span>General</span>
        <span style={{ alignSelf: "stretch" }}><Separator orientation="vertical" /></span>
        <span>Members</span>
        <span style={{ alignSelf: "stretch" }}><Separator orientation="vertical" /></span>
        <span>Billing</span>
      </div>
    </div>
  )
};
