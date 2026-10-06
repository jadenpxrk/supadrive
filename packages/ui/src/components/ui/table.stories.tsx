import type { Meta, StoryObj } from "@storybook/react-vite";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

const meta = {
  title: "UI/Table",
  component: Table,
  tags: ["autodocs"]
} satisfies Meta<typeof Table>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Table>
      <TableHeader>
        <TableRow><TableHead>Name</TableHead><TableHead>Status</TableHead></TableRow>
      </TableHeader>
      <TableBody>
        <TableRow><TableCell>Memory sync</TableCell><TableCell>Ready</TableCell></TableRow>
        <TableRow><TableCell>Routine run</TableCell><TableCell>Queued</TableCell></TableRow>
      </TableBody>
    </Table>
  )
};

export const EmptyState: Story = {
  render: () => (
    <Table>
      <TableHeader>
        <TableRow><TableHead>Playbooks</TableHead></TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>No playbooks yet</TableCell>
        </TableRow>
        <TableRow><TableCell>Create a playbook to get started</TableCell></TableRow>
      </TableBody>
    </Table>
  ),
};
