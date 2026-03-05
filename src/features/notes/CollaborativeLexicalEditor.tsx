import { useEffect, useMemo, useRef } from 'react';
import { AutoLinkNode, LinkNode } from '@lexical/link';
import { ListItemNode, ListNode } from '@lexical/list';
import { TRANSFORMERS } from '@lexical/markdown';
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { CollaborationPlugin } from '@lexical/react/LexicalCollaborationPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { HeadingNode, QuoteNode } from '@lexical/rich-text';
import type { Provider } from '@lexical/yjs';
import { $createParagraphNode, $createTextNode, $getRoot, $getSelection, $isRangeSelection } from 'lexical';
import { Doc } from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { editorStateToLexicalSnapshot, normalizeLexicalState } from './lexicalState';
import { notesLexicalTheme } from './lexicalTheme';

export type CollabConnectionStatus = 'connected' | 'connecting' | 'disconnected';

export interface NoteCollaborationSession {
  roomId: string;
  websocketUrl: string;
  token: string;
  expiresAt: string;
}

interface CollaborativeLexicalEditorProps {
  noteId: string;
  initialLexicalState: Record<string, unknown>;
  collaborationSession: NoteCollaborationSession | null;
  userName: string;
  editable: boolean;
  onDocumentChange: (payload: { lexicalState: Record<string, unknown>; plainText: string }) => void;
  pendingAssetEmbed?: { embed_id: string; label: string; reference: string } | null;
  onAssetEmbedApplied?: (embedId: string) => void;
  onSelectedNodeChange?: (nodeKey: string | null) => void;
  onConnectionStatusChange?: (status: CollabConnectionStatus) => void;
  onPresenceChange?: (activeEditors: number, names: string[]) => void;
}

const EditablePlugin = ({ editable }: { editable: boolean }) => {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    editor.setEditable(editable);
  }, [editor, editable]);

  return null;
};

const noteAwareNames = (provider: WebsocketProvider): string[] => {
  const values = Array.from(provider.awareness.getStates().values());
  const names = values
    .map((entry) => {
      if (!entry || typeof entry !== 'object') {
        return '';
      }

      const state = entry as Record<string, unknown>;
      const topLevelName = state.name;
      if (typeof topLevelName === 'string' && topLevelName.trim()) {
        return topLevelName.trim();
      }

      const user = state.user;
      if (!user || typeof user !== 'object') {
        return '';
      }

      const nestedName = (user as { name?: unknown }).name;
      return typeof nestedName === 'string' ? nestedName.trim() : '';
    })
    .filter(Boolean);

  return [...new Set(names)];
};

const AssetEmbedInsertPlugin = ({
  pendingAssetEmbed,
  onAssetEmbedApplied,
}: {
  pendingAssetEmbed?: { embed_id: string; label: string; reference: string } | null;
  onAssetEmbedApplied?: (embedId: string) => void;
}) => {
  const [editor] = useLexicalComposerContext();
  const processedEmbedsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!editor.isEditable() || !pendingAssetEmbed || processedEmbedsRef.current.has(pendingAssetEmbed.embed_id)) {
      return;
    }

    processedEmbedsRef.current.add(pendingAssetEmbed.embed_id);
    editor.update(() => {
      const paragraph = $createParagraphNode();
      paragraph.append($createTextNode(`Asset: ${pendingAssetEmbed.label} (${pendingAssetEmbed.reference})`));
      $getRoot().append(paragraph);
    });
    onAssetEmbedApplied?.(pendingAssetEmbed.embed_id);
  }, [editor, onAssetEmbedApplied, pendingAssetEmbed]);

  return null;
};

const SelectionTrackingPlugin = ({ onSelectedNodeChange }: { onSelectedNodeChange?: (nodeKey: string | null) => void }) => {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!onSelectedNodeChange) {
      return undefined;
    }

    return editor.registerUpdateListener(({ editorState }) => {
      editorState.read(() => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) {
          onSelectedNodeChange(selection.anchor.getNode().getKey() || null);
          return;
        }
        onSelectedNodeChange(null);
      });
    });
  }, [editor, onSelectedNodeChange]);

  return null;
};

export const CollaborativeLexicalEditor = ({
  noteId,
  initialLexicalState,
  collaborationSession,
  userName,
  editable,
  onDocumentChange,
  pendingAssetEmbed,
  onAssetEmbedApplied,
  onSelectedNodeChange,
  onConnectionStatusChange,
  onPresenceChange,
}: CollaborativeLexicalEditorProps) => {
  const providerRef = useRef<WebsocketProvider | null>(null);

  const initialConfig = useMemo(
    () => ({
      namespace: `hub-note-${noteId}`,
      theme: notesLexicalTheme,
      editorState: JSON.stringify(normalizeLexicalState(initialLexicalState)),
      editable,
      nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode],
      onError: (error: Error) => {
        throw error;
      },
    }),
    [editable, initialLexicalState, noteId],
  );

  const providerFactory = useMemo(() => {
    return (id: string, yjsDocMap: Map<string, Doc>): Provider => {
      if (!collaborationSession) {
        throw new Error('Collaboration session is required for provider creation.');
      }

      const existingDoc = yjsDocMap.get(id);
      const doc = existingDoc || new Doc();
      if (!existingDoc) {
        yjsDocMap.set(id, doc);
      }

      const provider = new WebsocketProvider(collaborationSession.websocketUrl, collaborationSession.roomId, doc, {
        connect: true,
        params: {
          ws_ticket: collaborationSession.token,
          doc_id: collaborationSession.roomId,
        },
      });

      providerRef.current = provider;
      return provider as unknown as Provider;
    };
  }, [collaborationSession]);

  useEffect(() => {
    if (!collaborationSession) {
      return;
    }

    let cancelled = false;
    let cleanup = () => {};

    const attach = () => {
      const provider = providerRef.current;
      if (!provider || cancelled) {
        if (!cancelled) {
          window.setTimeout(attach, 25);
        }
        return;
      }

      const applyPresence = () => {
        const names = noteAwareNames(provider);
        const editorCount = Math.max(provider.awareness.getStates().size, 1);
        onPresenceChange?.(editorCount, names);
      };

      const handleStatus = ({ status }: { status: CollabConnectionStatus }) => {
        onConnectionStatusChange?.(status);
      };

      const handleAwarenessChange = () => {
        applyPresence();
      };

      provider.on('status', handleStatus);
      provider.awareness.on('change', handleAwarenessChange);
      applyPresence();

      cleanup = () => {
        provider.off('status', handleStatus);
        provider.awareness.off('change', handleAwarenessChange);
        provider.disconnect();
        (provider as unknown as { destroy: () => void }).destroy();
        providerRef.current = null;
      };
    };

    attach();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [collaborationSession, onConnectionStatusChange, onPresenceChange]);

  return (
    <LexicalComposer initialConfig={initialConfig}>
      <EditablePlugin editable={editable} />
      <RichTextPlugin
        contentEditable={
          <ContentEditable
            className="hub-editor__content min-h-56 rounded-panel border border-border-muted bg-surface-elevated px-3 py-3 text-sm text-text focus-visible:outline-none"
            aria-label="Project note editor"
          />
        }
        placeholder={<div className="hub-editor__placeholder">Write project notes...</div>}
        ErrorBoundary={LexicalErrorBoundary}
      />
      <OnChangePlugin
        ignoreHistoryMergeTagChange
        ignoreSelectionChange
        onChange={(editorState) => {
          onDocumentChange(editorStateToLexicalSnapshot(editorState));
        }}
      />
      <SelectionTrackingPlugin onSelectedNodeChange={onSelectedNodeChange} />
      <AssetEmbedInsertPlugin pendingAssetEmbed={pendingAssetEmbed} onAssetEmbedApplied={onAssetEmbedApplied} />
      <ListPlugin />
      <LinkPlugin />
      <MarkdownShortcutPlugin transformers={TRANSFORMERS} />
      {collaborationSession ? (
        <CollaborationPlugin
          id={collaborationSession.roomId}
          providerFactory={providerFactory}
          shouldBootstrap
          initialEditorState={JSON.stringify(normalizeLexicalState(initialLexicalState))}
          awarenessData={{ name: userName }}
        />
      ) : null}
    </LexicalComposer>
  );
};
