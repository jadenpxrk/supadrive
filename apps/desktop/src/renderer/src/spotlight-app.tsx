import { sx } from "@supadrive/ui";
import { useEffect, useState } from "react";

import { useFilespaceQuery, useFolderQuery, useWorkspaceQuery } from "./queries";
import { SpotlightPanel } from "./components/spotlight-panel";
import { app } from "./styles/app.stylex";

export function SpotlightApp() {
  const workspaces = useWorkspaceQuery();
  const filespaces = useFilespaceQuery();
  const folder = useFolderQuery();
  const [open, setOpen] = useState(false);
  const [openToken, setOpenToken] = useState(0);

  useEffect(() => {
    const offOpen = window.supadrive.onSpotlightOpen(() => {
      setOpen(true);
      setOpenToken((value) => value + 1);
    });
    const offClose = window.supadrive.onSpotlightClose(() => {
      setOpen(false);
    });
    return () => {
      offOpen();
      offClose();
    };
  }, []);

  const mounted = folder.data?.state === "ready";
  const currentFilespaceID = filespaces.data?.currentFilespaceID ?? null;
  const spaceName = filespaces.data?.filespaces.find((item) => item.id === currentFilespaceID)?.name;
  const workspace =
    workspaces.data?.workspaces.find((item) => item.id === workspaces.data?.currentWorkspaceID)
    ?? workspaces.data?.workspaces[0];

  return (
    <div
      aria-hidden={!open}
      {...sx(open ? app.windowVisible : app.windowHidden)}
    >
      <SpotlightPanel
        canCreateSpace={Boolean(workspace)}
        currentFilespaceID={currentFilespaceID}
        filespaces={filespaces.data?.filespaces ?? []}
        mounted={Boolean(mounted)}
        openToken={openToken}
        presented={open}
        spaceName={spaceName}
        onClose={() => void window.supadrive.hideSpotlight()}
        onNewSpace={() => void window.supadrive.spotlightAction({ type: "new-space" })}
        onOpenFinder={() => void window.supadrive.spotlightAction({ type: "open-finder" })}
        onOpenSettings={(section) =>
          void window.supadrive.spotlightAction({ type: "open-settings", section })
        }
        onOpenSpaces={() => void window.supadrive.spotlightAction({ type: "open-spaces" })}
        onSelectSpace={(filespaceID) =>
          void window.supadrive.spotlightAction({ type: "select-space", filespaceID })
        }
      />
    </div>
  );
}
