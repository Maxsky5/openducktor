// The New MCP server dialog of the Agent assets page: agent-asset-form-dialog.tsx with
// agent-asset-form-sidebar.tsx, agent-asset-form-choices.tsx, and agent-asset-form-sections.tsx.
// The form opens with the user level, every runtime, and a local command. mcp-form.ts fills it.
// From the md breakpoint, the pages of the form are a column of buttons. A narrower window shows
// them in a select.
import { Check, LoaderCircle, Plus, Save, SlidersHorizontal, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { RUNTIME_LABELS } from "../../sample/models";
import { WORKSPACE } from "../../sample/workspace";
import { flag } from "../flag";
import { Button } from "../ui/Button";
import { Combobox } from "../ui/Combobox";
import { Input } from "../ui/Input";
import { RuntimeIcon } from "../ui/RuntimeIcon";
import { ASSET_FORM_TEXT as TEXT, ASSET_RUNTIMES } from "./model";
import "../studio/StartDialog.css";
import "./McpServerForm.css";

/** ChoiceCard: an option card with its mark, its title, and its hint. */
function Choice({
  title,
  hint,
  checked = false,
  name,
}: {
  title: string;
  hint: string;
  checked?: boolean;
  name: string;
}): ReactElement {
  return (
    <span className="mf-card" data-checked={flag(checked)} data-mcp-choice={name}>
      <span className="mf-radio">
        <Check />
      </span>
      <span className="mf-card-text">
        <b>{title}</b>
        <small>{hint}</small>
      </span>
    </span>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="mf-section">
      <b className="mf-label">{label}</b>
      {children}
    </div>
  );
}

function Field({
  label,
  children,
  transport,
}: {
  label: string;
  children: ReactNode;
  /** The transport that shows the field. */
  transport?: "stdio" | "remote";
}): ReactElement {
  return (
    <div className="mf-field" hidden={transport === "remote"} data-mcp-transport={transport}>
      <b className="mf-label">{label}</b>
      {children}
    </div>
  );
}

/** ListField without entries: a dashed button that adds the first one. */
function EmptyList({
  label,
  add,
  transport,
}: {
  label: string;
  add: string;
  transport: "stdio" | "remote";
}): ReactElement {
  return (
    <div className="mf-section" hidden={transport === "remote"} data-mcp-transport={transport}>
      <b className="mf-label">{label}</b>
      <span className="mf-add">
        <Plus />
        {add}
      </span>
    </div>
  );
}

function Pages(): ReactElement {
  return (
    <div className="mf-side">
      <Combobox className="mf-pages">
        <span>{TEXT.general}</span>
      </Combobox>
      <div className="mf-nav">
        <Button variant="accent" className="mf-page">
          <SlidersHorizontal />
          {TEXT.general}
        </Button>
        <span className="mf-nav-label">{TEXT.runtimeOptions}</span>
        {ASSET_RUNTIMES.map((kind) => (
          <Button variant="ghost" className="mf-page" key={kind}>
            <RuntimeIcon kind={kind} />
            {RUNTIME_LABELS[kind]}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function McpServerForm(): ReactElement {
  return (
    <div className="st-overlay mf-overlay" hidden data-mcp-form="">
      <div className="mf-dialog" data-dialog-box="">
        <div className="mf-head">
          <b>{TEXT.title}</b>
          <p>{TEXT.description}</p>
          <span className="mf-close">
            <X />
          </span>
        </div>
        <div className="mf-body">
          <Pages />
          <div className="mf-fields" data-mcp-fields="">
            <Section label={TEXT.level}>
              <div className="mf-pair">
                <Choice name="user" title={TEXT.user} hint={TEXT.userHint} checked />
                <Choice name="repository" title={TEXT.repository} hint={`Only ${WORKSPACE}`} />
              </div>
            </Section>
            <Section label={TEXT.runtimes}>
              <div className="mf-runtimes">
                {ASSET_RUNTIMES.map((kind) => (
                  <span className="mf-card mf-runtime" data-checked="" key={kind}>
                    <span className="mf-check">
                      <Check />
                    </span>
                    <span className="mf-runtime-name">
                      <RuntimeIcon kind={kind} />
                      <b>{RUNTIME_LABELS[kind]}</b>
                    </span>
                  </span>
                ))}
              </div>
            </Section>
            <Field label={TEXT.name}>
              <Input placeholder={TEXT.namePlaceholder} data-mcp-name="" />
            </Field>
            <Section label={TEXT.transport}>
              <div className="mf-pair">
                <Choice name="stdio" title={TEXT.stdio} hint={TEXT.stdioHint} checked />
                <Choice name="remote" title={TEXT.remote} hint={TEXT.remoteHint} />
              </div>
            </Section>
            <Field label={TEXT.command} transport="stdio">
              <Input className="mono" placeholder={TEXT.commandPlaceholder} />
            </Field>
            <EmptyList label={TEXT.arguments} add={TEXT.addArgument} transport="stdio" />
            <Field label={TEXT.url} transport="remote">
              <Input className="mono" placeholder={TEXT.urlPlaceholder} data-mcp-url="" />
            </Field>
            <EmptyList label={TEXT.headers} add={TEXT.addHeader} transport="remote" />
          </div>
        </div>
        <div className="mf-foot">
          <Button variant="outline">{TEXT.cancel}</Button>
          <Button data-mcp-submit="">
            <Save className="ui-idle-icon" />
            <LoaderCircle className="ui-busy-icon spin" />
            {TEXT.submit}
          </Button>
        </div>
      </div>
    </div>
  );
}
