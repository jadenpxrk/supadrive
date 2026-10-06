import type { Meta, StoryObj } from "@storybook/react-vite";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "./chart";

const data = [
  { label: "Mon", value: 12 },
  { label: "Tue", value: 18 },
  { label: "Wed", value: 9 }
];

const config = {
  value: {
    label: "Items",
    color: "rgb(var(--bg-accent-primary))"
  }
} satisfies ChartConfig;

const meta = {
  title: "UI/Chart",
  component: ChartContainer,
  tags: ["autodocs"]
} satisfies Meta<typeof ChartContainer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    config,
    children: null
  },
  render: () => (
    <div style={{ width: "100%", maxWidth: "36rem" }}>
      <ChartContainer style={{ width: "100%", height: "16rem" }} config={config}>
        <BarChart data={data}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="value" fill="var(--color-value)" radius={4} />
        </BarChart>
      </ChartContainer>
    </div>
  )
};
