// The table of the Agent assets page: agent-asset-table-frame.tsx, agent-asset-table.tsx, and
// agent-asset-runtime-cell.tsx. One row for each name, and one column for each runtime. A row that
// a later step adds has `later`, and it waits hidden. A scene shows the connection of a cell when
// the runtime reports it.
import { ChevronRight, Lock, LogIn, Plus, UserRound } from "lucide-react";
import type { ReactElement } from "react";
import { RUNTIME_LABELS } from "../../sample/models";
import { Button } from "../ui/Button";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import { Switch } from "../ui/Switch";
import {
  ASSET_RUNTIMES,
  ASSETS_TEXT,
  type AssetCell,
  type AssetConnection,
  type AssetRowData,
} from "./model";
import "./AssetTable.css";

function Connection({ state }: { state: AssetConnection }): ReactElement {
  if (state === "sign-in")
    return (
      <Button variant="outline" size="xs" className="aa-sign-in">
        <LogIn />
        {ASSETS_TEXT.signIn}
      </Button>
    );
  return (
    <span className="aa-connection" data-connection="">
      <i />
      <span>{ASSETS_TEXT.connected}</span>
    </span>
  );
}

/** LockedSwitch: the runtime has no setting that turns the asset off. */
function LockedSwitch(): ReactElement {
  return (
    <span className="aa-locked">
      <span>
        <Lock />
      </span>
    </span>
  );
}

function RuntimeCell({ cell }: { cell: AssetCell }): ReactElement {
  switch (cell.state) {
    case "add":
      return (
        <span className="aa-add">
          <Plus />
        </span>
      );
    case "none":
      return <span className="aa-none">—</span>;
    case "locked":
      return <LockedSwitch />;
    case "on":
    case "off":
      return (
        <span className="aa-present">
          <span className="aa-switch">
            <Switch checked={cell.state === "on"} />
          </span>
          {cell.connection && <Connection state={cell.connection} />}
        </span>
      );
  }
}

function Row({ row }: { row: AssetRowData }): ReactElement {
  return (
    <li className="aa-row" data-asset-row={row.name}>
      <span className="aa-name" data-asset-name="">
        <ChevronRight />
        <b>{row.name}</b>
        {row.chips && (
          <span className="aa-chips">
            {row.chips.map((chip) => (
              <span className="aa-chip" key={chip}>
                {chip === "onlyYou" && <UserRound />}
                {ASSETS_TEXT[chip]}
              </span>
            ))}
          </span>
        )}
      </span>
      {ASSET_RUNTIMES.map((kind) => (
        <span className="aa-cell" data-asset-cell={kind} key={kind}>
          <RuntimeCell cell={row.cells[kind]} />
        </span>
      ))}
      {row.description && <p>{row.description}</p>}
    </li>
  );
}

export function AssetTable({ rows }: { rows: readonly AssetRowData[] }): ReactElement {
  return (
    <div className="aa-table">
      <div className="aa-head">
        <span className="aa-head-name">{ASSETS_TEXT.name}</span>
        {ASSET_RUNTIMES.map((kind) => (
          <span className="aa-head-runtime" key={kind}>
            <RuntimeIcon kind={kind} />
            <span>{RUNTIME_LABELS[kind]}</span>
          </span>
        ))}
      </div>
      <ul>
        {rows.map((row) => (
          <Row row={row} key={row.name} />
        ))}
      </ul>
    </div>
  );
}
