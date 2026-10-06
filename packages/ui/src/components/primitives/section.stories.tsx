import type { Meta, StoryObj } from "@storybook/react-vite";

import { Box } from "./box";
import { Paragraph } from "./paragraph";
import { Section } from "./section";
import { Stack } from "./stack";

const meta = {
  title: "Primitives/Section",
  component: Section,
  tags: ["autodocs"],
} satisfies Meta<typeof Section>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Section heading="Account">
      <Box background="base" border="base" borderRadius="large" padding="base">
        <Paragraph color="subdued">Section owns heading rhythm and vertical spacing.</Paragraph>
      </Box>
    </Section>
  ),
};

export const WithoutPadding: Story = {
  render: () => (
    <Stack gap="base">
      <Section heading="Compact" padding="none">
        <Paragraph color="subdued">No vertical section padding.</Paragraph>
      </Section>
    </Stack>
  ),
};

