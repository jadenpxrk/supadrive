import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { QueryContainer } from "./query-container";
import { Text } from "./text";

const meta = {
  title: "Primitives/QueryContainer",
  component: QueryContainer,
  tags: ["autodocs"],
} satisfies Meta<typeof QueryContainer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <QueryContainer containerName="story-container">
      <Box background="subdued" border="subdued" borderRadius="large" padding="base">
        <Text>Container boundary for responsive primitive behavior.</Text>
      </Box>
    </QueryContainer>
  ),
};

