import type { Meta, StoryObj } from "@storybook/react-vite";
import { Input } from "./input";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "./field";

const meta = {
  title: "UI/Field",
  component: Field,
  tags: ["autodocs"]
} satisfies Meta<typeof Field>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="field-email">Email</FieldLabel>
        <Input id="field-email" placeholder="name@example.com" />
        <FieldDescription>Used for account notifications.</FieldDescription>
      </Field>
    </FieldGroup>
  )
};

export const Invalid: Story = {
  render: () => (
    <FieldGroup>
      <Field invalid>
        <FieldLabel htmlFor="field-email-invalid">Email</FieldLabel>
        <Input id="field-email-invalid" defaultValue="not-an-email" aria-invalid />
        <FieldDescription>Enter a valid email address.</FieldDescription>
      </Field>
    </FieldGroup>
  )
};
