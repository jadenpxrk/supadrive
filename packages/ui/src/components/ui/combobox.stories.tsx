import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxList
} from "./combobox";

const meta = {
  title: "UI/Combobox",
  component: Combobox,
  tags: ["autodocs"]
} satisfies Meta<typeof Combobox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Combobox items={[
      "All",
      "Memory",
      "Queue",
      "Routine",
      "Journal",
      "Contacts",
      "Projects",
      "Workspaces",
      "Templates",
      "Recents",
      "Flags"
    ]}>
      <ComboboxInput placeholder="Search views" />
      <ComboboxContent>
        <ComboboxEmpty>No views found.</ComboboxEmpty>
        <ComboboxList>
          <ComboboxGroup>
            <ComboboxCollection>
              {(item: string) => <ComboboxItem key={item} value={item}>{item}</ComboboxItem>}
            </ComboboxCollection>
          </ComboboxGroup>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "0.5rem" }}>
      {(["sm", "default", "lg"] as const).map((size) => (
        <Combobox
          key={size}
          items={[
            "All",
            "Memory",
            "Queue",
            "Routine",
            "Journal"
          ]}
        >
          <ComboboxInput size={size} placeholder={`Search views (${size})`} />
          <ComboboxContent size={size}>
            <ComboboxEmpty>No views found.</ComboboxEmpty>
            <ComboboxList>
              <ComboboxGroup>
                <ComboboxCollection>
                  {(item: string) => <ComboboxItem key={item} value={item}>{item}</ComboboxItem>}
                </ComboboxCollection>
              </ComboboxGroup>
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      ))}
    </div>
  )
};
