import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../ui/button";
import { Box } from "./box";
import { Page } from "./page";
import { Paragraph } from "./paragraph";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Page",
  component: Page,
  tags: ["autodocs"],
} satisfies Meta<typeof Page>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Page
      heading="Sources"
      primaryAction={<Button size="sm">Add source</Button>}
      secondaryActions={<Button size="sm" variant="outline">Import</Button>}
    >
      <Box background="base" border="base" borderRadius="large" padding="base">
        <Paragraph color="subdued">Main page content sits in the page width and spacing system.</Paragraph>
      </Box>
    </Page>
  ),
};

export const WithAside: Story = {
  render: () => (
    <Page
      heading="Memory"
      aside={
        <Box background="subdued" border="subdued" borderRadius="large" padding="base">
          <Stack gap="small">
            <Text type="strong">Aside</Text>
            <Paragraph color="subdued">Supporting metadata or actions.</Paragraph>
          </Stack>
        </Box>
      }
    >
      <Box background="base" border="base" borderRadius="large" padding="base">
        <Paragraph color="subdued">Primary content remains first in the layout.</Paragraph>
      </Box>
    </Page>
  ),
};

