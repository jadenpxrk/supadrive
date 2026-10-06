import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuList,
  NavigationMenuLink,
  NavigationMenuTrigger
} from "./navigation-menu";

const meta = {
  title: "UI/NavigationMenu",
  component: NavigationMenu,
  tags: ["autodocs"]
} satisfies Meta<typeof NavigationMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <NavigationMenu>
      <NavigationMenuList>
        <NavigationMenuItem>
          <NavigationMenuTrigger>Memory</NavigationMenuTrigger>
          <NavigationMenuContent>
            <NavigationMenuLink href="#">Workspaces</NavigationMenuLink>
            <NavigationMenuLink href="#">Routines</NavigationMenuLink>
            <NavigationMenuLink href="#">Journal</NavigationMenuLink>
          </NavigationMenuContent>
        </NavigationMenuItem>
        <NavigationMenuItem>
          <NavigationMenuTrigger>Settings</NavigationMenuTrigger>
          <NavigationMenuContent>
            <NavigationMenuLink href="#">Profile</NavigationMenuLink>
            <NavigationMenuLink href="#">Preferences</NavigationMenuLink>
          </NavigationMenuContent>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  )
};

export const Sizes: Story = {
  render: () => (
    <div style={{ display: "flex", gap: "1rem", alignItems: "center", flexWrap: "wrap" }}>
      {(["sm", "default", "lg"] as const).map((size) => (
        <NavigationMenu key={size}>
          <NavigationMenuList>
            <NavigationMenuItem>
              <NavigationMenuTrigger size={size}>Memory</NavigationMenuTrigger>
              <NavigationMenuContent size={size}>
                <NavigationMenuLink href="#">Workspaces</NavigationMenuLink>
                <NavigationMenuLink href="#">Routines</NavigationMenuLink>
                <NavigationMenuLink href="#">Journal</NavigationMenuLink>
              </NavigationMenuContent>
            </NavigationMenuItem>
            <NavigationMenuItem>
              <NavigationMenuTrigger size={size}>Settings</NavigationMenuTrigger>
              <NavigationMenuContent size={size}>
                <NavigationMenuLink href="#">Profile</NavigationMenuLink>
                <NavigationMenuLink href="#">Preferences</NavigationMenuLink>
              </NavigationMenuContent>
            </NavigationMenuItem>
          </NavigationMenuList>
        </NavigationMenu>
      ))}
    </div>
  )
}
