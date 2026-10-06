import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  ButtonRow,
  Callout,
  DetailField,
  DetailList,
  List,
  ListRow,
  ListTitle,
  ScreenHeader,
  ScreenPage,
  ScreenPanel,
  ScreenStat
} from "./screen-layout";

const meta = {
  title: "UI/ScreenLayout",
  component: ScreenPage,
  tags: ["autodocs"]
} satisfies Meta<typeof ScreenPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <ScreenPage width="narrow">
      <ScreenHeader
        eyebrow="Settings"
        title="Memory"
        description="Manage stored context."
        aside={<Button size="sm">Save</Button>}
      />
      <ScreenPanel title="Summary" description="Current memory state.">
        <ScreenStat label="Sources" value="12" detail="Synced" />
        <Callout>Review pending imports before they are used.</Callout>
        <DetailList>
          <DetailField label="Status" value="Ready" />
          <DetailField label="Scope" value="Workspace" />
        </DetailList>
        <List>
          <ListRow><ListTitle>Project brief</ListTitle></ListRow>
          <ListRow><ListTitle>Weekly routine</ListTitle></ListRow>
        </List>
        <ButtonRow><Button size="sm">Continue</Button></ButtonRow>
      </ScreenPanel>
    </ScreenPage>
  )
};
