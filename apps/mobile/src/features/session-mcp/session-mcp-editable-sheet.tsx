import type {
  RuntimeKind,
  RuntimeProfileId,
  SessionMcpOptionsTarget,
  SessionMcpServerOverrides,
  WorkspaceRecord,
  WorkspaceSession,
} from "@openducktor/contracts";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  compactSessionMcpOverrides,
  countSessionMcpOverrides,
  effectiveSessionMcpEnabled,
  SESSION_MCP_CONNECTION_STATE_LABEL,
  toggleSessionMcpOverride,
} from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import { useSessionMcpOptions } from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import { useSavedDraftMcpOverrides } from "@openducktor/frontend-core/session-mcp/use-saved-draft-mcp-overrides";
import {
  type WorkspaceCheckoutRef,
  workspaceCheckoutRef,
} from "@openducktor/frontend-core/workspaces/workspace-runner";
import { type ReactElement, useState } from "react";
import { View } from "react-native";
import { useCommandGate } from "@/host-session/active-session-context";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { Toggle } from "@/ui/fields";
import { FormField, SelectTrigger } from "@/ui/form-rows";
import { haptics } from "@/ui/haptics";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { SessionMcpQueryBody } from "./session-mcp-query-body";
import {
  MCP_CONNECTION_STATE_TONE,
  resolveMobileMcpLockText,
  sessionMcpStyles as styles,
} from "./session-mcp-styles";

export type EditableSessionMcpSheetProps = {
  visible: boolean;
  onClose: () => void;
  workspace: WorkspaceCheckoutRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  overrides: SessionMcpServerOverrides | undefined;
  onChangeOverrides: (next: SessionMcpServerOverrides | undefined) => void;
  disabled?: boolean | undefined;
};

/** Pre-start editable MCP server picker presented as an in-place sheet. */
export function EditableSessionMcpSheet({
  visible,
  onClose,
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
}: EditableSessionMcpSheetProps): ReactElement {
  const gate = useCommandGate();
  const { optionsQuery, connectionsByName } = useSessionMcpOptions({
    workspace,
    runtimeKind,
    runtimeProfileId,
    target,
    enabled: visible && gate.open,
  });

  const compacted = compactSessionMcpOverrides(overrides);
  const overrideCount = countSessionMcpOverrides(compacted);
  const servers = optionsQuery.data?.servers ?? [];
  const rowDisabled = disabled || optionsQuery.isFetching;

  return (
    <InPlaceSheet
      visible={visible}
      title="MCP servers"
      onClose={onClose}
      footer={
        overrideCount > 0 ? (
          <Button
            label="Reset to defaults"
            icon="rotate-ccw"
            variant="outline"
            disabled={rowDisabled}
            onPress={() => {
              haptics.selection();
              onChangeOverrides(undefined);
            }}
            fill
          />
        ) : undefined
      }
    >
      <View style={styles.sheetBody}>
        {!gate.open && !optionsQuery.data ? (
          <Callout
            tone="warning"
            title="Not connected"
            message="Reconnect to the host to load MCP servers."
          />
        ) : (
          <SessionMcpQueryBody
            isPending={optionsQuery.isPending}
            isError={optionsQuery.isError}
            error={optionsQuery.error}
            onRetry={() => {
              void optionsQuery.refetch();
            }}
            loadingLabel="Loading MCP servers"
            errorTitle="MCP servers did not load"
            note={optionsQuery.data?.note}
            isEmpty={servers.length === 0}
            emptyMessage="No MCP servers are configured for this runtime."
          >
            <View style={styles.list}>
              {servers.map((option) => {
                const locked = option.lockedReason !== null;
                const enabled = effectiveSessionMcpEnabled(compacted, option);
                const connection = connectionsByName.get(option.name);
                const lockText = resolveMobileMcpLockText(option);
                const isRowDisabled = rowDisabled || locked;
                return (
                  <Touchable
                    key={option.name}
                    feedback="opacity"
                    disabled={isRowDisabled}
                    accessibilityRole="switch"
                    accessibilityLabel={option.name}
                    accessibilityState={{ checked: enabled, disabled: isRowDisabled }}
                    onPress={() => {
                      haptics.selection();
                      onChangeOverrides(toggleSessionMcpOverride(compacted, option, !enabled));
                    }}
                    style={styles.row}
                  >
                    <View style={styles.rowMain}>
                      <View style={styles.rowHeader}>
                        <Text
                          variant="subhead"
                          weight="medium"
                          numberOfLines={1}
                          style={styles.rowName}
                        >
                          {option.name}
                        </Text>
                        {!locked && compacted?.[option.name] !== undefined ? (
                          <Badge label="Overridden" tone="primary" />
                        ) : null}
                        {connection ? (
                          <Badge
                            label={SESSION_MCP_CONNECTION_STATE_LABEL[connection.state]}
                            tone={MCP_CONNECTION_STATE_TONE[connection.state]}
                          />
                        ) : null}
                      </View>
                      {connection?.error ? (
                        <Text variant="footnote" tone="red">
                          {connection.error}
                        </Text>
                      ) : null}
                      {lockText ? (
                        <Text variant="footnote" tone="secondary">
                          {lockText}
                        </Text>
                      ) : null}
                    </View>
                    <Toggle value={enabled} disabled={isRowDisabled} />
                  </Touchable>
                );
              })}
            </View>
          </SessionMcpQueryBody>
        )}
      </View>
    </InPlaceSheet>
  );
}

/** Form field trigger + editable MCP sheet for session-start and fork forms. */
export function SessionMcpFormField({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
  hint,
}: {
  workspace: WorkspaceCheckoutRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  overrides: SessionMcpServerOverrides | undefined;
  onChangeOverrides: (next: SessionMcpServerOverrides | undefined) => void;
  disabled?: boolean | undefined;
  hint?: string | null | undefined;
}): ReactElement | null {
  const supported = useSessionMcpCapability();
  const [open, setOpen] = useState(false);

  if (!supported || !workspace || !runtimeKind || !target) return null;

  const overrideCount = countSessionMcpOverrides(overrides);
  const summary = overrideCount > 0 ? `${overrideCount} changed` : "Runtime defaults";

  return (
    <>
      <FormField label="MCP servers" hint={hint}>
        <SelectTrigger
          icon="cable"
          value={summary}
          placeholder="Runtime defaults"
          accessibilityLabel={`MCP servers: ${summary}`}
          accessibilityHint="Opens MCP servers for this session."
          disabled={disabled}
          onPress={() => {
            blurFocusedField();
            setOpen(true);
          }}
        />
      </FormField>
      <EditableSessionMcpSheet
        visible={open}
        onClose={() => setOpen(false)}
        workspace={workspace}
        runtimeKind={runtimeKind}
        runtimeProfileId={runtimeProfileId}
        target={target}
        overrides={overrides}
        onChangeOverrides={onChangeOverrides}
        disabled={disabled}
      />
    </>
  );
}

/** Editable MCP section for saved-but-unbound sessions during failed startup recovery. */
export function SavedUnboundSessionMcpSection({
  workspace,
  record,
  disabled = false,
}: {
  workspace: Pick<WorkspaceRecord, "workspaceId" | "checkouts">;
  record: WorkspaceSession;
  disabled?: boolean | undefined;
}): ReactElement | null {
  const gate = useCommandGate();
  const draftMcp = useSavedDraftMcpOverrides({
    workspace,
    record,
    disabled: disabled || !gate.open,
  });

  if (record.externalSessionId !== null) return null;

  return (
    <View style={styles.recoveryCard}>
      <SessionMcpFormField
        workspace={workspaceCheckoutRef(workspace, record.runnerId)}
        runtimeKind={record.runtimeKind}
        runtimeProfileId={record.runtimeProfileId}
        target={{ workingDirectory: record.executionTarget.workingDirectory }}
        overrides={draftMcp.overrides}
        onChangeOverrides={(next) => {
          void draftMcp.saveDraftMcpServers(next).catch(() => undefined);
        }}
        disabled={disabled || !gate.open || draftMcp.saving}
        hint={!gate.open ? "Reconnect to the host to save MCP server changes." : undefined}
      />
      {draftMcp.saveError ? (
        <Callout
          tone="destructive"
          title="Could not save MCP servers"
          message={draftMcp.saveError}
        />
      ) : null}
    </View>
  );
}
