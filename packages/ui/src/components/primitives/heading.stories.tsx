import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Heading } from "./heading";
import { Stack } from "./stack";

const meta = {
  title: "Primitives/Heading",
  component: Heading,
  tags: ["autodocs"],
} satisfies Meta<typeof Heading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: "Workspace memory",
  },
};

export const Clamped: Story = {
  render: () => (
    <Box background="base" border="base" borderRadius="large" padding="base">
      <Stack gap="small">
        <Heading lineClamp={1}>A very long heading that clamps cleanly inside dense product surfaces</Heading>
        <Heading accessibilityVisibility="exclusive">Screen reader only heading</Heading>
      </Stack>
    </Box>
  ),
};

