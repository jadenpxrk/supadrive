import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Sidebar,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  sx,
  useSidebar,
} from "@supadrive/ui";

import { IconTooltip } from "../icon-tooltip";
import { app } from "../../styles/app.stylex";

type AppShellProps = {
  embedded?: boolean;
  sidebar: ReactNode;
  header: ReactNode;
  status?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
};

export function AppShell({ children, embedded = false, header, notice, sidebar, status }: AppShellProps) {
  const [open, setOpen] = useState(true);

  return (
    <SidebarProvider
      sx={embedded ? app.shellEmbedded : app.shellRoot}
      open={open}
      onOpenChange={setOpen}
    >
      <ResizablePanelGroup sx={app.shellGroup} orientation="horizontal">
        {open ? (
          <>
            <ResizablePanel
              sx={app.minZero}
              defaultSize="13.5rem"
              id="supadrive-sidebar"
              maxSize="18rem"
              minSize="12rem"
            >
              <Sidebar
                sx={app.fullHeight}
                collapsible="none"
                style={{ "--sidebar-width": "100%" } as CSSProperties}
              >
                {sidebar}
              </Sidebar>
            </ResizablePanel>
            <ResizableHandle />
          </>
        ) : null}
        <ResizablePanel sx={app.minZero} defaultSize="70%" minSize="50%">
          <SidebarInset sx={app.inset}>
            <AppMainHeader header={header} />
            <div {...sx(app.insetBody)}>{children}</div>
            {status ? (
              <footer {...sx(app.footer)}>
                {status}
              </footer>
            ) : null}
            {notice}
          </SidebarInset>
        </ResizablePanel>
      </ResizablePanelGroup>
    </SidebarProvider>
  );
}

function AppMainHeader({ header }: { header: ReactNode }) {
  const { open } = useSidebar();

  return (
    <header
      data-app-region="drag"
      {...sx([app.mainHeader, open ? app.mainHeaderOpen : app.mainHeaderClosed])}
    >
      {!open ? (
        <div data-app-region="no-drag" {...sx(app.headerNav)}>
          <IconTooltip label="Toggle sidebar">
            <SidebarTrigger size="icon-xs" />
          </IconTooltip>
        </div>
      ) : null}
      {header}
    </header>
  );
}
