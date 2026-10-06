import type { Meta, StoryObj } from "@storybook/react-vite";

import { Grid } from "./grid";
import { Image } from "./image";

const meta = {
  title: "Primitives/Image",
  component: Image,
  tags: ["autodocs"],
} satisfies Meta<typeof Image>;

export default meta;
type Story = StoryObj<typeof meta>;

const src = "https://images.unsplash.com/photo-1497366754035-f200968a6e72?auto=format&fit=crop&w=1200&q=80";

export const Default: Story = {
  args: {
    alt: "Office workspace",
    aspectRatio: "16/9",
    border: "subdued",
    borderRadius: "large",
    objectFit: "cover",
    src,
  },
};

export const AspectRatios: Story = {
  render: () => (
    <Grid gridTemplateColumns="three" gap="base">
      <Image alt="Square workspace" aspectRatio="1/1" border="subdued" borderRadius="large" objectFit="cover" src={src} />
      <Image alt="Wide workspace" aspectRatio="16/9" border="subdued" borderRadius="large" objectFit="cover" src={src} />
      <Image alt="Classic workspace" aspectRatio="4/3" border="subdued" borderRadius="large" objectFit="cover" src={src} />
    </Grid>
  ),
};

