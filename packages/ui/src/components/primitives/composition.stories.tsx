import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { Box } from "./box";
import { Clickable } from "./clickable";
import { Grid } from "./grid";
import { Heading } from "./heading";
import { Image } from "./image";
import { OrderedList } from "./ordered-list";
import { Page } from "./page";
import { Paragraph } from "./paragraph";
import { QueryContainer } from "./query-container";
import { Section } from "./section";
import { Stack } from "./stack";
import { Text } from "./text";

const meta = {
  title: "Primitives/Composition",
  tags: ["autodocs"],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Overview: Story = {
  render: () => (
    <Page
      heading="Primitive API"
      inlineSize="base"
      primaryAction={<Button size="sm">Save</Button>}
      secondaryActions={<Button size="sm" variant="outline">Preview</Button>}
      aside={
        <Box background="subdued" border="subdued" borderRadius="large" padding="base">
          <Stack gap="small">
            <Text type="strong">Aside</Text>
            <Paragraph color="subdued">Page aside content uses the same primitive field grammar.</Paragraph>
          </Stack>
        </Box>
      }
    >
      <Stack gap="large">
        <Section heading="Typography">
          <Stack gap="small">
            <Heading>Heading</Heading>
            <Paragraph color="subdued">Paragraph supports color, tone, line clamp, direction, and tabular number fields.</Paragraph>
            <Text tone="success">Text supports tone and inline emphasis fields.</Text>
          </Stack>
        </Section>
        <Section heading="Layout">
          <Grid gridTemplateColumns="three" gap="base">
            <Box background="base" border="base" borderRadius="large" padding="base">
              <Stack gap="small">
                <Text type="strong">Box</Text>
                <Paragraph color="subdued">Background, border, radius, padding, sizing, overflow, and accessibility fields.</Paragraph>
              </Stack>
            </Box>
            <Box background="subdued" border="subdued" borderRadius="large" padding="base">
              <Stack direction="inline" gap="small" alignItems="center">
                <Badge variant="tonal">Stack</Badge>
                <Text>Inline direction</Text>
              </Stack>
            </Box>
            <Clickable background="strong" borderRadius="large" padding="base" onClick={() => undefined}>
              <Stack gap="small">
                <Text type="strong">Clickable</Text>
                <Paragraph color="subdued">Clickable surface without app-side classes.</Paragraph>
              </Stack>
            </Clickable>
          </Grid>
        </Section>
        <Section heading="Media and Lists">
          <Grid gridTemplateColumns="two" gap="base">
            <Image
              alt="Office workspace"
              aspectRatio="16/9"
              border="subdued"
              borderRadius="large"
              objectFit="cover"
              src="https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=1200&q=80"
            />
            <Box background="base" border="subdued" borderRadius="large" padding="base">
              <OrderedList>
                <li>Define the API in `base-design-system`.</li>
                <li>Map fields to StyleX tokens.</li>
                <li>Use primitives from product code.</li>
              </OrderedList>
            </Box>
          </Grid>
        </Section>
        <QueryContainer containerName="primitive-demo">
          <Box background="subdued" borderRadius="large" padding="base">
            <Text>QueryContainer creates a container boundary for responsive primitive behavior.</Text>
          </Box>
        </QueryContainer>
      </Stack>
    </Page>
  ),
};
