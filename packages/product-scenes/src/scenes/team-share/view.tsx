// Shared settings of a repository: Sam saves two settings in the repository, Git takes the file to
// Maya, and Maya trusts it. Sources: repository-sharing-scope.tsx, sharing-control.tsx, and
// trust-review-dialog.tsx in packages/frontend/src/components/features/settings/repository-sharing,
// repository-control.tsx, and model-defaults-table.tsx. Each window shows the app under the md
// breakpoint, so the two windows fit side by side. The people and the line of Git over the windows
// are not app UI. The markup holds the last frame: the file is on the remote branch, and the
// settings of Maya use its values. A stage without room for two windows shows the window of Maya.
import type { ReactElement, ReactNode } from "react";
import { SceneFrame, type SceneViewProps } from "../../frame/SceneFrame";
import { Board } from "../../replicas/board/Board";
import { BoardHead } from "../../replicas/board/BoardHead";
import { flag } from "../../replicas/flag";
import { Replica } from "../../replicas/Replica";
import { CompactSettings } from "../../replicas/settings/CompactSettings";
import { TrustDialog, TrustNotice } from "../../replicas/settings/RepositoryTrust";
import { ModelDefaults, SharedModel } from "../../replicas/settings/ModelDefaults";
import {
  MODEL_TABLE_TEXT,
  type ModelSetting,
  modelValueText,
  type SharedModelView,
  SHARING_LABELS,
  TRUST_DIALOG_TEXT,
  TRUST_NOTICE_TEXT,
} from "../../replicas/settings/sharing";
import { AppWindow } from "../../replicas/shell/AppWindow";
import { Pointer } from "../../replicas/shell/Pointer";
import { WORKSPACE, WORKSPACES } from "../../sample/workspace";
import { GitTrack } from "./GitTrack";
import {
  BOARD,
  FILE_NAME,
  MAYA_CHECKOUT,
  NAVS,
  PEOPLE,
  type Person,
  SHARED,
  VIEWS,
} from "./sample";
import { PulledFile, SharedFile } from "./SharedFile";
import "./view.css";

const REPOSITORY = { name: WORKSPACE, tile: WORKSPACES[0].tile } as const;

/** The window of one person: the Kanban board, and the settings over it. */
function Checkout({
  person,
  keys,
  away = false,
  settings,
  overlay,
}: {
  person: Person;
  keys: SceneViewProps["keys"];
  /** The other person works now. */
  away?: boolean;
  /** The settings, which `hidden` closes in the static frame. */
  settings: { hidden?: boolean; pane: ReactNode };
  overlay?: ReactNode;
}): ReactElement {
  return (
    <div className="tsh-checkout" data-away={flag(away)} data-checkout={person}>
      <AppWindow
        nested
        chrome={{ sidebar: "full", nav: NAVS[person], version: null, pinned: true, page: "kanban" }}
        keys={keys}
        className="tsh-window"
        overlay={
          <>
            <CompactSettings
              section="Repositories"
              repository={REPOSITORY}
              repositorySection="Agents"
              hidden={settings.hidden ?? false}
            >
              {settings.pane}
            </CompactSettings>
            {overlay}
          </>
        }
      >
        <BoardHead />
        <Board board={BOARD} lanes={["open"]} />
      </AppWindow>
      <span className="tsh-glow" data-glow="" />
    </div>
  );
}

/** The two models that the scene shares. The window leaves out the rows of the roles. */
function SharedModels({ views }: { views: Record<ModelSetting, SharedModelView> }): ReactElement {
  return (
    <div className="tsh-models">
      <ModelDefaults>
        {(["defaultModel", "namingModel"] as const).map((setting) => (
          <SharedModel
            key={setting}
            setting={setting}
            view={views[setting]}
            shared={SHARED[setting]}
          />
        ))}
      </ModelDefaults>
    </div>
  );
}

export function TeamShareView(props: SceneViewProps): ReactElement {
  const { sam, maya } = PEOPLE;
  const { defaultModel, namingModel, source } = MODEL_TABLE_TEXT;
  return (
    <SceneFrame
      {...props}
      name="team-share"
      alt={`Two OpenDucktor windows side by side: the checkout of ${sam.name} and the checkout of ${maya.name}, with a line of Git over them. ${sam.name} trusts the checkout already. In Settings, Repositories, Agents, ${sam.name} selects ${SHARING_LABELS.local} on ${defaultModel.title}, ${modelValueText(SHARED.defaultModel)}, and on ${namingModel.title}, ${modelValueText(SHARED.namingModel)}. The two controls change to ${SHARING_LABELS.shared}, and the source of the two models changes from ${source.repository} to ${source.file}. ${sam.name} selects Save settings. The new file ${FILE_NAME} shows with the two models. git push takes the file to origin/main, and git pull takes it to the checkout of ${maya.name}. ${maya.name} opens Settings, which shows ${TRUST_NOTICE_TEXT.review.title}. ${maya.name} selects ${TRUST_NOTICE_TEXT.review.action}, reads the two values, and selects ${TRUST_DIALOG_TEXT.confirm}. Settings then shows ${TRUST_NOTICE_TEXT.trusted.title}, and the two settings of ${maya.name} use the models of ${sam.name} with the source ${source.file}.`}
    >
      <Replica className="tsh-scene" data-side="maya">
        <GitTrack />
        <div className="tsh-view">
          <div className="tsh-world" data-world="">
            <Checkout
              person="sam"
              keys={props.keys}
              away
              settings={{
                hidden: true,
                pane: (
                  <>
                    <TrustNotice state="trusted" />
                    <SharedModels views={VIEWS.samAfter} />
                  </>
                ),
              }}
            />
            <Checkout
              person="maya"
              keys={props.keys}
              settings={{
                pane: (
                  <>
                    <TrustNotice state="trusted" />
                    <SharedModels views={VIEWS.mayaAfter} />
                  </>
                ),
              }}
              overlay={<TrustDialog workspace={WORKSPACE} path={MAYA_CHECKOUT} shared={SHARED} />}
            />
          </div>
        </div>
        <SharedFile />
        <PulledFile />
        <Pointer />
      </Replica>
    </SceneFrame>
  );
}
