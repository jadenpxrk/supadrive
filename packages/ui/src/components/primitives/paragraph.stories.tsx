import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Paragraph } from "./paragraph";
import { Stack } from "./stack";

const meta = {
  title: "Primitives/Paragraph",
  component: Paragraph,
  tags: ["autodocs"],
} satisfies Meta<typeof Paragraph>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: "Paragraph text uses the shared body rhythm and color tokens.",
  },
};

export const Variants: Story = {
  render: () => (
    <Box background="base" border="base" borderRadius="large" padding="base">
      <Stack gap="small">
        <Paragraph>Base paragraph text.</Paragraph>
        <Paragraph color="subdued">Subdued supporting paragraph text.</Paragraph>
        <Paragraph tone="critical">Critical paragraph tone.</Paragraph>
        <Paragraph fontVariantNumeric="tabular-nums">Tabular numbers: 12,345.67</Paragraph>
      </Stack>
    </Box>
  ),
};

