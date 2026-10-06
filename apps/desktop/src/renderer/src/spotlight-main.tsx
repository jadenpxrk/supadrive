import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@supadrive/ui";

import { queryClient } from "./queries";
import { SpotlightApp } from "./spotlight-app";
import { installThemeListeners } from "./theme";
import "./styles.css";

installThemeListeners();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SpotlightApp />
      </TooltipProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
