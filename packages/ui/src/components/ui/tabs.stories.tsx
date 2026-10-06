import type { Meta, StoryObj } from "@storybook/react-vite";
import { Tabs, TabsList, TabsTrigger } from "./tabs";

const meta = {
  title: "UI/Tabs",
  component: Tabs,
  tags: ["autodocs"]
} satisfies Meta<typeof Tabs>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Tabs defaultValue="integrations">
      <TabsList>
        <TabsTrigger value="integrations">
          Integrations <span>7</span>
        </TabsTrigger>
        <TabsTrigger value="mcp">
          MCP servers <span>85</span>
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
};

export const Segmented: Story = {
  render: () => (
    <Tabs defaultValue="current">
      <TabsList variant="segmented">
        <TabsTrigger value="current">Current</TabsTrigger>
        <TabsTrigger value="previous">Previous</TabsTrigger>
      </TabsList>
    </Tabs>
  )
};
