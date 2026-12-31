export type DeviceTab = {
  id: string;
  initial: string;
  url: string;
  title: string;
  returnTo?: string | undefined;
};

type Selection = { kind: "device"; id: string } | { kind: "runner"; id: string; claim: boolean };

export type TabSession = {
  devices: DeviceTab[];
  selected: Selection | null;
  screen: "tabs" | "page";
  creating: boolean;
};

type Change =
  | { type: "list" | "new" | "cancel" }
  | { type: "open"; tab: DeviceTab }
  | { type: "visit"; id: string; url: string; title: string }
  | { type: "select"; selection: Selection }
  | { type: "workspaceOpened"; id: string; fromDevice?: string | undefined }
  | { type: "close"; kind: Selection["kind"]; id: string };

export function deviceTab(url: string, returnTo?: string): DeviceTab {
  return { id: crypto.randomUUID(), initial: url, url, title: "", returnTo };
}

export function startTabs(url: string | null): TabSession {
  const empty: TabSession = { devices: [], selected: null, screen: "tabs", creating: false };
  return url ? changeTabs(empty, { type: "open", tab: deviceTab(url) }) : empty;
}

export function changeTabs(state: TabSession, action: Change): TabSession {
  switch (action.type) {
    case "list":
      return { ...state, screen: "tabs", creating: false };
    case "new":
      return { ...state, creating: true };
    case "cancel":
      return { ...state, creating: false };
    case "open":
      return {
        devices: [...state.devices, action.tab],
        selected: { kind: "device", id: action.tab.id },
        screen: "page",
        creating: false,
      };
    case "workspaceOpened": {
      const devices = action.fromDevice
        ? state.devices.map((tab) =>
            tab.id === action.fromDevice ? { ...tab, returnTo: action.id } : tab,
          )
        : state.devices;
      return {
        devices,
        selected: { kind: "runner", id: action.id, claim: true },
        screen: "page",
        creating: false,
      };
    }
    case "select":
      return { ...state, selected: action.selection, screen: "page", creating: false };
    case "visit": {
      const current = state.devices.find((tab) => tab.id === action.id);
      if (!current || (current.url === action.url && current.title === action.title)) return state;
      const devices = state.devices.map((tab) =>
        tab === current ? { ...tab, url: action.url, title: action.title } : tab,
      );
      return { ...state, devices };
    }
    case "close": {
      const devices =
        action.kind === "device"
          ? state.devices.filter((tab) => tab.id !== action.id)
          : state.devices;
      if (state.selected?.kind !== action.kind || state.selected.id !== action.id)
        return { ...state, devices };
      return { devices, selected: null, screen: "tabs", creating: false };
    }
  }
}
