import type { AgentSessionModelSelection, WorkflowEditorChatContext } from "@openducktor/contracts";
import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import {
  type AgentChatComposerDraft,
  createEmptyComposerDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { perConnection } from "@openducktor/frontend-core/lib/per-connection";
import { appendWorkflowEditorContextToParts } from "@openducktor/frontend-core/sessions/messages/workflow-editor-context-parts";
import type { AgentChatDraftPersistence } from "@openducktor/frontend-core/sessions/send/agent-chat-draft-scope";
import type { AgentUserMessagePart } from "@openducktor/core";
import { createStore, type StoreApi, useStore } from "zustand";
import { z } from "zod";
import type { ClientStorage } from "@openducktor/frontend-core/platform/client-storage";

/** The content of the right panel of the workflow editor while the chat is open. */
type EditorSidePanelTab = "chat" | "details";

/** The open state of the side panels of the workflow editor, which the device keeps. */
type EditorPanels = { readonly left: boolean; readonly right: boolean };

const EDITOR_PANELS_STORAGE_KEY = "openducktor:workflow-editor:panels:v1";
const editorPanelsSchema = z.strictObject({ left: z.boolean(), right: z.boolean() });
/** A first editor shows the element list and keeps the chat closed. */
const DEFAULT_EDITOR_PANELS: EditorPanels = { left: true, right: false };

/** The saved open state of the panels. A failed read starts with the default panels. */
const readEditorPanels = (storage: ClientStorage): EditorPanels => {
  try {
    const saved = storage.getItem(EDITOR_PANELS_STORAGE_KEY);
    return saved === null ? DEFAULT_EDITOR_PANELS : editorPanelsSchema.parse(JSON.parse(saved));
  } catch (error) {
    console.error("[workflow-editor] Failed to read the saved panels.", { error });
    return DEFAULT_EDITOR_PANELS;
  }
};

const writeEditorPanels = (storage: ClientStorage, panels: EditorPanels): void => {
  try {
    storage.setItem(EDITOR_PANELS_STORAGE_KEY, JSON.stringify(panels));
  } catch (error) {
    console.error("[workflow-editor] Failed to save the panels.", { error });
  }
};

/** The new chat of one workspace: its launch ID, its model, and its unsent first message. */
type EditorNewChat = {
  /** Counts the new chats of the workspace. A launch that saves a session starts the next one. */
  readonly generation: number;
  /** Names the launch of the first message, from the first send on. The host keeps it unique. */
  readonly draftId: string | null;
  /** The model that the user chose. Null uses the default model of the workspace. */
  readonly selectedModel: AgentSessionModelSelection | null;
  readonly composer: AgentChatComposerDraft;
  readonly composerVersion: number;
};

export type EditorWorkspaceChat = {
  /**
   * The open `Workflow designer` session, or null for a new chat. Undefined until the user picks
   * one in this app run: the editor URL then names the session.
   */
  readonly sessionId: string | null | undefined;
  readonly newChat: EditorNewChat;
};

type EditorChatState = {
  /** The right panel shows the chat and the details of the selection. */
  readonly open: boolean;
  /** The element list at the left. Each panel opens and closes on its own. */
  readonly outlineOpen: boolean;
  readonly tab: EditorSidePanelTab;
  readonly chats: Readonly<Partial<Record<string, EditorWorkspaceChat>>>;
  /** The workflow that the editor shows, which each message from the chat names. */
  readonly openWorkflow: WorkflowEditorChatContext | null;
};

type EditorChatActions = {
  /** Shows or hides the right panel. It keeps its tab. */
  togglePanel: () => void;
  /** Hides the right panel, as after a drag that made it zero wide. */
  closePanel: () => void;
  toggleOutline: () => void;
  /** Hides the element list, as after a drag that made it zero wide. */
  closeOutline: () => void;
  /** Shows a session of a workspace in the chat of the right panel. */
  openSession: (workspaceId: string, sessionId: string) => void;
  showTab: (tab: EditorSidePanelTab) => void;
  /** Opens a session of a workspace, or its new chat with null. */
  selectSession: (workspaceId: string, sessionId: string | null) => void;
  /** Opens the session that the new chat of a workspace saved, and starts the next new chat. */
  openStartedSession: (workspaceId: string, sessionId: string) => void;
  setNewChatModel: (workspaceId: string, selectedModel: AgentSessionModelSelection | null) => void;
  /** The launch ID of the new chat of a workspace. The first call makes it. */
  newChatDraftId: (workspaceId: string) => string;
  setOpenWorkflow: (context: WorkflowEditorChatContext | null) => void;
  /** The composer draft of one new chat of a workspace, kept in memory. */
  newChatComposer: (workspaceId: string, generation: number) => AgentChatDraftPersistence;
};

export type EditorChatStore = StoreApi<EditorChatState & EditorChatActions>;

const FIRST_NEW_CHAT: EditorNewChat = {
  generation: 0,
  draftId: null,
  selectedModel: null,
  composer: createEmptyComposerDraft(),
  composerVersion: 0,
};

/** The chat of a workspace that the user did not change yet: a new chat. */
const EMPTY_WORKSPACE_CHAT: EditorWorkspaceChat = {
  sessionId: undefined,
  newChat: FIRST_NEW_CHAT,
};

/** The chat of a workspace. A workspace without a chat yet shows a new chat. */
export const workspaceChatOf = (state: EditorChatState, workspaceId: string): EditorWorkspaceChat =>
  state.chats[workspaceId] ?? EMPTY_WORKSPACE_CHAT;

/**
 * The state of the side panels and the chat of the workflow editor. It stays in memory for the
 * client connection, so a move to another workflow, another version, or another page keeps the
 * panels, the open session, and the unsent message of a new chat. The device keeps the open state
 * of the panels.
 */
export const createEditorChatStore = (storage: ClientStorage): EditorChatStore =>
  createStore<EditorChatState & EditorChatActions>()((set, get) => {
    const savedPanels = readEditorPanels(storage);
    /** Shows or hides a panel, and saves the open state of both panels. */
    const setPanels = (change: Partial<EditorPanels>): void => {
      const { open, outlineOpen } = get();
      const panels = { right: open, left: outlineOpen, ...change };
      set({ open: panels.right, outlineOpen: panels.left });
      writeEditorPanels(storage, panels);
    };
    const chatOf = (workspaceId: string): EditorWorkspaceChat =>
      workspaceChatOf(get(), workspaceId);
    const updateChat = (
      workspaceId: string,
      change: (chat: EditorWorkspaceChat) => EditorWorkspaceChat,
    ): void =>
      set(({ chats }) => ({ chats: { ...chats, [workspaceId]: change(chatOf(workspaceId)) } }));
    const updateNewChat = (
      workspaceId: string,
      change: (draft: EditorNewChat) => EditorNewChat,
    ): void => updateChat(workspaceId, (chat) => ({ ...chat, newChat: change(chat.newChat) }));
    // The composer draft of the current new chat of each workspace.
    const persistences = new Map<
      string,
      { readonly generation: number; readonly persistence: AgentChatDraftPersistence }
    >();
    return {
      open: savedPanels.right,
      outlineOpen: savedPanels.left,
      tab: "chat",
      chats: {},
      openWorkflow: null,
      togglePanel: () => setPanels({ right: !get().open }),
      closePanel: () => setPanels({ right: false }),
      toggleOutline: () => setPanels({ left: !get().outlineOpen }),
      closeOutline: () => setPanels({ left: false }),
      openSession: (workspaceId, sessionId) => {
        updateChat(workspaceId, (chat) => ({ ...chat, sessionId }));
        set({ tab: "chat" });
        setPanels({ right: true });
      },
      showTab: (tab) => set({ tab }),
      selectSession: (workspaceId, sessionId) =>
        updateChat(workspaceId, (chat) => ({ ...chat, sessionId })),
      openStartedSession: (workspaceId, sessionId) =>
        updateChat(workspaceId, (chat) => ({
          sessionId,
          newChat: { ...FIRST_NEW_CHAT, generation: chat.newChat.generation + 1 },
        })),
      setNewChatModel: (workspaceId, selectedModel) =>
        updateNewChat(workspaceId, (draft) => ({ ...draft, selectedModel })),
      newChatDraftId: (workspaceId) => {
        const known = chatOf(workspaceId).newChat.draftId;
        if (known) return known;
        const draftId = `workflow-designer-chat:${crypto.randomUUID()}`;
        updateNewChat(workspaceId, (draft) => ({ ...draft, draftId }));
        return draftId;
      },
      setOpenWorkflow: (openWorkflow) => set({ openWorkflow }),
      newChatComposer: (workspaceId, generation) => {
        const known = persistences.get(workspaceId);
        if (known?.generation === generation) return known.persistence;
        const targetKey = `workflow-editor-chat:${workspaceId}:${generation}`;
        // A later new chat of the workspace has another generation, so this one writes nothing.
        const current = (): EditorNewChat | null => {
          const draft = chatOf(workspaceId).newChat;
          return draft.generation === generation ? draft : null;
        };
        const write = (composer: AgentChatComposerDraft): number => {
          const version = (current()?.composerVersion ?? 0) + 1;
          if (current())
            updateNewChat(workspaceId, (draft) => ({
              ...draft,
              composer,
              composerVersion: version,
            }));
          return version;
        };
        const persistence: AgentChatDraftPersistence = {
          targetKey,
          hydrate: () => current()?.composer ?? createEmptyComposerDraft(),
          set: write,
          readVersion: () => current()?.composerVersion ?? null,
          clear: (options) => {
            const draft = current();
            if (!draft) return false;
            const expected = options?.onlyIfVersion;
            if (expected != null && expected !== draft.composerVersion) return false;
            write(createEmptyComposerDraft());
            return true;
          },
          flush: async () => {},
        };
        persistences.set(workspaceId, { generation, persistence });
        return persistence;
      },
    };
  });

const storeOf = perConnection((connection) => createEditorChatStore(connection.layoutStorage));

export const useEditorChatStore = (): EditorChatStore => storeOf(useClientConnection());

export const useEditorChat = <Selected>(
  select: (state: EditorChatState & EditorChatActions) => Selected,
): Selected => useStore(useEditorChatStore(), select);

/**
 * Adds the workflow that the editor shows at send time to the parts of a message from the chat.
 * A message without an open workflow, such as one sent while the next workflow loads, names none.
 */
export const decorateWithOpenWorkflow =
  (store: EditorChatStore) =>
  (parts: AgentUserMessagePart[]): AgentUserMessagePart[] => {
    const { openWorkflow } = store.getState();
    return openWorkflow ? appendWorkflowEditorContextToParts(parts, openWorkflow) : parts;
  };
