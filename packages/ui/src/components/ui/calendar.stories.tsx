import type { Meta, StoryObj } from "@storybook/react-vite";
import { Calendar } from "./calendar";

const meta = {
  title: "UI/Calendar",
  tags: ["autodocs"]
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div style={{ width: "fit-content", maxWidth: "100%" }}>
      <Calendar
        mode="range"
        defaultMonth={new Date(2026, 5, 1)}
        numberOfMonths={2}
        selected={{ from: new Date(2026, 5, 17), to: new Date(2026, 5, 23) }}
      />
    </div>
  )
};
