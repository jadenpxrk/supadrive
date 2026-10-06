import type { Meta, StoryObj } from "@storybook/react-vite";

import { Clickable } from "./clickable";
import { Grid } from "./grid";
import { Paragraph } from "./paragraph";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Clickable",
  component: Clickable,
  tags: ["autodocs"],
} satisfies Meta<typeof Clickable>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ButtonSurface: Story = {
  render: () => (
    <Clickable background="base" border="base" borderRadius="large" padding="base" onClick={() => undefined}>
      <Stack gap="small">
        <Text type="strong">Open source</Text>
        <Paragraph color="subdued">A clickable surface with button behavior.</Paragraph>
      </Stack>
    </Clickable>
  ),
};

export const LinkSurface: Story = {
  render: () => (
    <Grid gridTemplateColumns="two" gap="base">
      <Clickable href="#" background="base" border="base" borderRadius="large" padding="base">
        <Stack gap="small">
          <Text type="strong">Internal link</Text>
          <Paragraph color="subdued">Renders as an anchor when href is present.</Paragraph>
        </Stack>
      </Clickable>
      <Clickable disabled background="subdued" border="subdued" borderRadius="large" padding="base">
        <Stack gap="small">
          <Text type="strong">Disabled</Text>
          <Paragraph color="subdued">Disabled state keeps the same surface structure.</Paragraph>
        </Stack>
      </Clickable>
    </Grid>
  ),
};

