import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Text",
  component: Text,
  tags: ["autodocs"],
} satisfies Meta<typeof Text>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: "Inline text",
  },
};

export const Variants: Story = {
  render: () => (
    <Box background="base" border="base" borderRadius="large" padding="base">
      <Stack gap="small">
        <Text>Base text</Text>
        <Text color="subdued">Subdued text</Text>
        <Text type="strong">Strong text</Text>
        <Text tone="success">Success tone</Text>
        <Text tone="critical">Critical tone</Text>
        <Text fontVariantNumeric="tabular-nums">12,345.67</Text>
      </Stack>
    </Box>
  ),
};

