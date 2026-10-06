import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Stack",
  component: Stack,
  tags: ["autodocs"],
} satisfies Meta<typeof Stack>;

export default meta;
type Story = StoryObj<typeof meta>;

function Pill({ children }: { children: string }) {
  return (
    <Box background="subdued" border="subdued" borderRadius="large" paddingInline="base" paddingBlock="small">
      <Text type="strong">{children}</Text>
    </Box>
  );
}

export const Block: Story = {
  render: () => (
    <Stack gap="base">
      <Pill>First</Pill>
      <Pill>Second</Pill>
      <Pill>Third</Pill>
    </Stack>
  ),
};

export const Inline: Story = {
  render: () => (
    <Stack direction="inline" gap="small" alignItems="center">
      <Pill>One</Pill>
      <Pill>Two</Pill>
      <Pill>Three</Pill>
    </Stack>
  ),
};

