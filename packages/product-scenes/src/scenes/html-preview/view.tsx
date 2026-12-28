// A page that the agent publishes in a workspace session. The visitor asks to try the weights of
// the search ranking, and the agent answers with an interactive page in the transcript: the score
// formula with one slider for each weight, and the notes that rank again with each change. The
// full-screen view of the page is a template. The markup holds the frame after the visitor moved
// the slider of the title match, with the full-screen view closed: the frame that shows both the
// chat and the page. Sources: agent-chat-html-preview.tsx and html-preview-frame.tsx in
// packages/frontend/src/components/features/agents/agent-chat.
import type { ReactElement } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Stock } from "../../frame/Stock";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Pointer } from "../../replicas/shell/Pointer";
import { Composer, ComposerDraft } from "../../replicas/studio/Composer";
import { HtmlPreviewDialog } from "../../replicas/studio/HtmlPreviewDialog";
import { RepoActions } from "../../replicas/studio/RepoActions";
import { SessionPane } from "../../replicas/studio/SessionPage";
import { WorkspaceSessionHeader } from "../../replicas/studio/WorkspaceSessionHeader";
import { AgentText } from "../../replicas/transcript/AgentText";
import { HtmlPreviewRow } from "../../replicas/transcript/HtmlPreviewRow";
import { UserMessage } from "../../replicas/transcript/UserMessage";
import { Paragraph } from "../../replicas/ui/InlineCode";
import { signature } from "../../sample/sessions";
import { presetWeights } from "./ranking";
import { RankingPage } from "./RankingPage";
import {
  ENTRY,
  FIRST,
  type HtmlPreviewTemplate,
  OTHERS,
  PAGE_TITLE,
  SECOND,
  SESSION,
  TITLE,
  TUNED,
} from "./sample";
import "./view.css";

export function HtmlPreviewView(props: SceneViewProps): ReactElement {
  return (
    <SceneFrame
      {...props}
      name="html-preview"
      alt="A workspace session, Tune the search ranking, on Claude Code. The agent explained that the search score adds the title match, the body match, and the last edit of a note. The visitor writes: Make it interactive. I want to try other weights. The agent works, and an HTML Preview call runs. Then an interactive page shows in the transcript, in the theme of the app: the formula of the score with one slider for each weight, and six notes with a bar for their score. The visitor drags the slider of the title match from 1.0 to 2.6. The bars grow, and the note How sync works climbs from the fifth place to the first. Then the visitor selects Open full screen. The page opens in a large view with Preview, Source, the page width, and the zoom. The page starts again with the current weights and shows an excerpt of each note. The visitor selects Recent first, the three sliders move, and the note of today takes the first place."
      stock={
        <Stock name={"full-screen" satisfies HtmlPreviewTemplate}>
          <HtmlPreviewDialog title={PAGE_TITLE}>
            <RankingPage weights={presetWeights("current")} tall />
          </HtmlPreviewDialog>
        </Stock>
      }
    >
      <AppWindow
        chrome={{
          sidebar: "collapsed",
          nav: { scope: "current", entries: [{ ...ENTRY, time: "now" }, ...OTHERS] },
        }}
        keys={props.keys}
        className="hp-window"
        data-runtime={SESSION.runtime}
        overlay={<Pointer />}
      >
        <SessionPane
          header={
            <WorkspaceSessionHeader title={TITLE}>
              <RepoActions />
            </WorkspaceSessionHeader>
          }
          chat={
            <>
              <UserMessage time={FIRST.time} row="first-message">
                {FIRST.message}
              </UserMessage>
              <AgentText signature={signature(SESSION)} worked={FIRST.worked} row="first-reply">
                <Paragraph text={FIRST.reply} />
              </AgentText>
              <UserMessage time={SECOND.time} row="message">
                {SECOND.message}
              </UserMessage>
              <AgentText row="intro">
                <Paragraph text={SECOND.intro} />
              </AgentText>
              <HtmlPreviewRow time={SECOND.publishTime} row="preview">
                <RankingPage weights={TUNED} />
              </HtmlPreviewRow>
              <AgentText signature={signature(SESSION)} worked={SECOND.worked} row="final">
                <Paragraph text={SECOND.final} />
              </AgentText>
            </>
          }
          composer={
            <Composer session={SESSION} keys={props.keys}>
              <ComposerDraft />
            </Composer>
          }
        />
      </AppWindow>
    </SceneFrame>
  );
}
