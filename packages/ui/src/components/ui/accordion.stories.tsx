import type { Meta, StoryObj } from "@storybook/react-vite";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "./accordion";

const meta = {
  title: "UI/Accordion",
  component: Accordion,
  tags: ["autodocs"]
} satisfies Meta<typeof Accordion>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Accordion defaultValue={["first"]}>
      <AccordionItem value="first">
        <AccordionTrigger>First section</AccordionTrigger>
        <AccordionContent>
          Text content for the first accordion section.
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="second">
        <AccordionTrigger>Second section</AccordionTrigger>
        <AccordionContent>
          Text content for the second accordion section.
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="third">
        <AccordionTrigger>Third section</AccordionTrigger>
        <AccordionContent>
          Text content for the third accordion section.
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
};
