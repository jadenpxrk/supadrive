import type { Meta, StoryObj } from "@storybook/react-vite"
import { Button } from "./button"
import { Toaster, toast } from "./sonner"

const meta = {
  title: "UI/Toaster",
  component: Toaster,
  tags: ["autodocs"],
} satisfies Meta<typeof Toaster>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: () => (
    <>
      <Toaster position="bottom-right" />
      <Button onClick={() => toast.success("Setting updated")}>Show toast</Button>
    </>
  ),
}
