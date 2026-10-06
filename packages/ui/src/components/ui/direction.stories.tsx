import type { Meta, StoryObj } from "@storybook/react-vite";
import { DirectionProvider, useDirection } from "./direction";

const meta = {
  title: "UI/DirectionProvider",
  component: DirectionProvider,
  tags: ["autodocs"]
} satisfies Meta<typeof DirectionProvider>;

export default meta;
type Story = StoryObj<typeof meta>;

function DirectionSample() {
  const direction = useDirection();
  return <div>Current direction: {direction}</div>;
}

export const Default: Story = {
  render: () => (
    <DirectionProvider direction="rtl">
      <DirectionSample />
    </DirectionProvider>
  )
};
