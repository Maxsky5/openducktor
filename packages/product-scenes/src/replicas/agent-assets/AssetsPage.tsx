// The Agent assets page: agent-assets-page.tsx. The header holds the title, the tabs of the three
// kinds with their counts, the search field, Refresh, and the New button of the open tab. The
// table of each tab stays mounted, as in the app, and assets-page.ts shows one tab at a time. The
// static frame shows the tab `kind`.
import { Plus, RefreshCcw, Search } from "lucide-react";
import type { ReactElement } from "react";
import { WORKSPACE } from "../../sample/workspace";
import { flag } from "../flag";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { AssetTable } from "./AssetTable";
import {
  ASSET_KIND_LABELS,
  ASSET_KINDS,
  type AssetKind,
  type AssetRowData,
  ASSETS_TEXT,
  assetsDescription,
} from "./model";
import "./AssetsPage.css";

type AssetsPageProps = {
  /** The open tab of the static frame. */
  kind: AssetKind;
  /** The rows of each tab that the scene opens. */
  rows: Partial<Record<AssetKind, readonly AssetRowData[]>>;
  counts: Record<AssetKind, number>;
};

export function AssetsPage({ kind, rows, counts }: AssetsPageProps): ReactElement {
  return (
    <div className="aa-page" data-assets-page="">
      <div className="aa-title">
        <strong>{ASSETS_TEXT.title}</strong>
        <p>{assetsDescription(WORKSPACE)}</p>
      </div>
      <div className="aa-bar">
        <div className="aa-tabs">
          {ASSET_KINDS.map((tab) => (
            <span
              className="aa-tab"
              data-checked={flag(tab === kind)}
              data-assets-tab={tab}
              key={tab}
            >
              {ASSET_KIND_LABELS[tab].many}
              <span data-assets-count={tab}>{counts[tab]}</span>
            </span>
          ))}
        </div>
        <div className="aa-tools">
          {ASSET_KINDS.map((tab) => (
            <span className="aa-search" hidden={tab !== kind} data-assets-of={tab} key={tab}>
              <Search />
              <Input placeholder={`Search ${ASSET_KIND_LABELS[tab].nouns}`} />
            </span>
          ))}
          <Button variant="outline" size="icon">
            <RefreshCcw />
          </Button>
          {ASSET_KINDS.map((tab) => (
            <Button
              className="aa-new"
              hidden={tab !== kind}
              data-assets-of={tab}
              data-new-asset={tab}
              key={tab}
            >
              <Plus />
              New {ASSET_KIND_LABELS[tab].noun}
            </Button>
          ))}
        </div>
      </div>
      {ASSET_KINDS.map((tab) => {
        const list = rows[tab];
        return list ? (
          <div className="aa-pane" hidden={tab !== kind} data-assets-of={tab} key={tab}>
            <AssetTable rows={list} />
          </div>
        ) : null;
      })}
    </div>
  );
}
