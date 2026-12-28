import { must } from "../../motion/dom";
import type { SceneBuilder } from "../../motion/scene";
import { assetsPage } from "../../replicas/agent-assets/assets-page";
import { mcpForm } from "../../replicas/agent-assets/mcp-form";
import { pointer } from "../../replicas/shell/cursor";
import { notify } from "../../replicas/shell/notify";
import { COUNTS, NEW_SERVER } from "./sample";

/** Seconds that the visitor reads the table before the pointer goes to New MCP server. */
const READ_TABLE = 1.3;

/** Seconds that the filled form rests before the pointer goes to Create MCP server. */
const READ_FORM = 0.35;

/** Seconds of the save: the host writes the server for each runtime and reads the lists again. */
const SAVING = 0.8;

/** Seconds from the close of the form to the connection that each runtime reports. */
const REPORTS = [
  ["claude", 0.75],
  ["codex", 1.1],
  ["opencode", 1.4],
] as const;

/** Seconds that the visitor reads the new row before the pointer goes to the Skills tab. */
const READ_ROW = 1.5;

/** Seconds that the skills stay before the loop ends. */
const HOLD = 2.6;

/**
 * The visitor is on the Kanban board and selects Agent assets in the footer of the sidebar. The
 * table shows the MCP servers of the four runtimes. The visitor opens New MCP server, where the
 * four runtimes are selected, types a name, selects Remote URL, and types the address. The save
 * writes the server for each runtime and reads the lists again, so the new row is in the table when
 * the dialog closes. Then each runtime reports its connection. Antigravity reports none. At the
 * end, the visitor opens the Skills tab, which shows its list at once. The markup holds the frame
 * before the Skills tab opens.
 */
export const build: SceneBuilder<"created"> = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const board = must(root, "[data-board-page]");
  const assets = must(root, "[data-assets-page]");
  const kanban = must(root, "[data-kanban]");
  const link = must(root, '[data-footer-link="agent-assets"]');
  const page = assetsPage(scene, root);
  const form = mcpForm(scene, root);
  const cursor = pointer(scene, root);
  const { name, url } = NEW_SERVER;

  // Start: the Kanban board is the current page, and the new server does not exist.
  root.dataset.pane = "sidebar";
  board.hidden = false;
  assets.hidden = true;
  kanban.setAttribute("aria-current", "true");
  link.removeAttribute("data-current");
  page.reset("mcp_server", name, COUNTS.mcp_server - 1);
  form.reset();

  // 1. The visitor selects Agent assets in the footer of the sidebar, and the page shows at once.
  const opened = cursor.click(() => link, 0.4, 0.8);
  scene.at(opened + 0.05, () => {
    root.dataset.pane = "main";
    kanban.removeAttribute("aria-current");
    link.toggleAttribute("data-current", true);
    board.hidden = true;
    assets.hidden = false;
  });
  scene.mark("page", opened);

  // 2. The visitor opens the form. Every runtime is selected.
  const asked = cursor.click(() => page.newButton("mcp_server"), opened + READ_TABLE, 0.85);
  form.open(asked + 0.05);
  scene.mark("form", asked);

  // 3. The visitor types the name, selects Remote URL, and types the address.
  const named = cursor.click(() => form.field("name"), asked + 0.65, 0.7);
  const nameEnd = form.type("name", name, named, 20);
  const picked = cursor.click(() => form.transport("remote"), nameEnd + 0.05, 0.5);
  form.setTransport("remote", picked);
  scene.mark("transport", picked);
  form.reveal("url", picked + 0.05);
  const aimed = cursor.click(() => form.field("url"), picked + 0.45, 0.4);
  const urlEnd = form.type("url", url, aimed, 40);

  // 4. The save closes the form. The row is in the table, and a notification confirms the server.
  const saved = cursor.click(form.submit, urlEnd + READ_FORM, 0.6);
  const created = saved + SAVING;
  form.save(saved + 0.05, created);
  page.add("mcp_server", name, COUNTS.mcp_server, created);
  notify(scene, must(root, "[data-toasts]"), "created", created, 3.2);
  scene.mark("created", created);

  // 5. The pointer rests on the new row while each runtime reports its connection.
  const rested = cursor.point(() => page.besideName(name), created + 0.05, 0.6);
  for (const [runtime, after] of REPORTS) page.connect(name, runtime, created + after);
  const connected = created + REPORTS[2][1];
  scene.mark("connected", connected);

  // 6. The visitor opens the Skills tab. The list shows at once.
  const leave = connected + READ_ROW;
  page.hover(() => page.row(name), rested - 0.1, leave + 0.1);
  const listed = cursor.click(() => page.tab("skill"), leave, 0.8);
  page.select("skill", listed + 0.05);
  scene.mark("skills", listed);
  cursor.hide(listed + 0.7);
  scene.endAt(listed + HOLD);
};
