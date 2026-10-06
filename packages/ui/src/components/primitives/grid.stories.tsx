import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Grid } from "./grid";
import { Text } from "./text";

const meta = {
  title: "Primitives/Grid",
  component: Grid,
  tags: ["autodocs"],
} satisfies Meta<typeof Grid>;

export default meta;
type Story = StoryObj<typeof meta>;

function Cell({ children }: { children: string }) {
  return (
    <Box background="subdued" border="subdued" borderRadius="large" padding="base">
      <Text type="strong">{children}</Text>
    </Box>
  );
}

export const Columns: Story = {
  render: () => (
    <Grid gridTemplateColumns="three" gap="base">
      <Cell>One</Cell>
      <Cell>Two</Cell>
      <Cell>Three</Cell>
    </Grid>
  ),
};

export const Sidebar: Story = {
  render: () => (
    <Grid gridTemplateColumns="content-sidebar" gap="base">
      <Cell>Content</Cell>
      <Cell>Aside</Cell>
    </Grid>
  ),
};

