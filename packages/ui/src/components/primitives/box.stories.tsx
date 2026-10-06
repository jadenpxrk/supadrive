import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Grid } from "./grid";
import { Paragraph } from "./paragraph";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Box",
  component: Box,
  tags: ["autodocs"],
} satisfies Meta<typeof Box>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    background: "base",
    border: "base",
    borderRadius: "large",
    padding: "base",
    children: "Box content",
  },
};

export const Surfaces: Story = {
  render: () => (
    <Grid gridTemplateColumns="three" gap="base">
      <Box background="transparent" border="base" borderRadius="large" padding="base">
        <Stack gap="small">
          <Text type="strong">Transparent</Text>
          <Paragraph color="subdued">Bordered surface without fill.</Paragraph>
        </Stack>
      </Box>
      <Box background="base" border="base" borderRadius="large" padding="base">
        <Stack gap="small">
          <Text type="strong">Base</Text>
          <Paragraph color="subdued">Default card-like surface.</Paragraph>
        </Stack>
      </Box>
      <Box background="subdued" border="subdued" borderRadius="large" padding="base">
        <Stack gap="small">
          <Text type="strong">Subdued</Text>
          <Paragraph color="subdued">Muted supporting surface.</Paragraph>
        </Stack>
      </Box>
    </Grid>
  ),
};

