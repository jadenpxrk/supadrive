export type SpotlightSettingsSection =
  | "account"
  | "preferences"
  | "filespace"
  | "keyboard"
  | "members"
  | "plan";

export type SpotlightAction =
  | { type: "close" }
  | { type: "open-spaces" }
  | { type: "open-settings"; section?: SpotlightSettingsSection }
  | { type: "new-space" }
  | { type: "select-space"; filespaceID: string }
  | { type: "open-finder" };
