// The Agent assets page of packages/frontend/src/pages/agent-assets in the app window: the MCP
// servers, the skills, and the subagents of every runtime. The visitor opens it from the footer of
// the sidebar, adds one MCP server to four runtimes, and opens the skills. The markup holds the
// frame before the Skills tab opens, because it shows the story best: the new server is in the
// table, with the connection of each runtime that reports one. The Kanban board, where the visitor
// starts, waits hidden in the page area, and the form waits hidden over the window.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { AssetsPage } from "../../replicas/agent-assets/AssetsPage";
import { McpServerForm } from "../../replicas/agent-assets/McpServerForm";
import { AFTER_CHANGE_NOTICE, createdTitle } from "../../replicas/agent-assets/model";
import { Board } from "../../replicas/board/Board";
import { BoardHead } from "../../replicas/board/BoardHead";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Pointer } from "../../replicas/shell/Pointer";
import { SuccessToast } from "../../replicas/shell/Toast";
import { ToastStack } from "../../replicas/shell/ToastStack";
import { BOARD, COUNTS, NAV, NEW_SERVER, SERVERS, SKILLS } from "./sample";
import "./view.css";

export function AgentAssetsView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="agent-assets"
      alt={`The OpenDucktor window shows the Kanban board. The visitor selects Agent assets in the footer of the sidebar. The Agent assets page lists ${SERVERS.length - 1} MCP servers in one table, with one column for each runtime: Claude, Codex, OpenCode, and Antigravity. Each cell shows a switch and the connection state of the server, or a button that adds the server to the runtime. The visitor selects New MCP server. The form has the four runtimes selected. The visitor types the name ${NEW_SERVER.name}, selects Remote URL, types ${NEW_SERVER.url}, and selects Create MCP server. The new server shows in the table with a switch in the four runtimes, and Claude, Codex, and OpenCode show Connected. Then the visitor opens the Skills tab, and the list of ${SKILLS.length} skills shows with their descriptions and their switches.`}
      stock={
        <Stock name="created">
          <SuccessToast title={createdTitle(NEW_SERVER.name)} description={AFTER_CHANGE_NOTICE} />
        </Stock>
      }
    >
      <AppWindow
        chrome={{ sidebar: "full", nav: NAV, version: null, pinned: true, page: "agent-assets" }}
        keys={props.keys}
        className="aa-window"
        pane="main"
        overlay={
          <>
            <McpServerForm />
            <ToastStack />
            <Pointer />
          </>
        }
      >
        <div className="aa-board" data-board-page="" hidden>
          <BoardHead />
          <Board board={BOARD} />
        </div>
        <AssetsPage
          kind="mcp_server"
          rows={{ mcp_server: SERVERS, skill: SKILLS }}
          counts={COUNTS}
        />
      </AppWindow>
    </SceneFrame>
  );
}
