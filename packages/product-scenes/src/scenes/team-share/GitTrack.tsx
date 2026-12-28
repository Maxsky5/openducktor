// The way of the file from one checkout to the other, over the two windows: the two people, and
// the line of Git between them with the remote branch in the middle. It is not app UI. The file
// goes to the remote with git push, and to the other checkout with git pull. handover.ts fills the
// line. The static frame shows the line after the pull.
import { GitBranch } from "lucide-react";
import type { ReactElement } from "react";
import { flag } from "../../replicas/flag";
import { PEOPLE, type Person } from "./sample";
import "./GitTrack.css";

const GIT_TEXT = { push: "git push", remote: "origin/main", pull: "git pull" } as const;

function PersonLabel({ person, away }: { person: Person; away: boolean }): ReactElement {
  const { name, path } = PEOPLE[person];
  return (
    <span className="gt-person" data-away={flag(away)} data-person={person}>
      <span className="gt-avatar">{name.charAt(0)}</span>
      <span className="gt-who">
        <b>{name}</b>
        <small className="mono">{path}</small>
      </span>
    </span>
  );
}

function Segment({ step }: { step: "push" | "pull" }): ReactElement {
  return (
    <span className="gt-segment" data-git-step={step}>
      <i data-git-fill="" />
      <small className="mono" data-git-label="">
        {GIT_TEXT[step]}
      </small>
    </span>
  );
}

export function GitTrack(): ReactElement {
  return (
    <div className="gt-track">
      <PersonLabel person="sam" away />
      <span className="gt-line" data-git-line="">
        <Segment step="push" />
        <span className="gt-remote">
          <GitBranch />
          <small className="mono">{GIT_TEXT.remote}</small>
        </span>
        <Segment step="pull" />
      </span>
      <PersonLabel person="maya" away={false} />
    </div>
  );
}
