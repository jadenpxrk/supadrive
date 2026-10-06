import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { OrderedList } from "./ordered-list";

const meta = {
  title: "Primitives/OrderedList",
  component: OrderedList,
  tags: ["autodocs"],
} satisfies Meta<typeof OrderedList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Box background="base" border="base" borderRadius="large" padding="base">
      <OrderedList>
        <li>Capture the source.</li>
        <li>Review the evidence.</li>
        <li>Save the result.</li>
      </OrderedList>
    </Box>
  ),
};

