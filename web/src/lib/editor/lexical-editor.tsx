/*
 *  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */

/**
 * LexicalEditor — WYSIWYG markdown editor using Meta's Lexical framework.
 *
 * Ported from Nimbalyst's NimbalystEditor + Editor.tsx.
 * Markdown import on init, markdown export on change.
 * Wraps content in nimbalyst-editor container for theming.
 */

import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { HashtagPlugin } from '@lexical/react/LexicalHashtagPlugin';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { TablePlugin } from '@lexical/react/LexicalTablePlugin';
import {
  $createParagraphNode,
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  COMMAND_PRIORITY_EDITOR,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import type { JSX, ReactNode } from 'react';
import * as Y from 'yjs';
import { diffChars } from 'diff';
import { updateSharedText } from './shared-markdown';
import { useEffect, useMemo, useRef } from 'react';

import type { WikiPageType } from '@/utils/wiki-link-util';

import ContentEditable from './content-editable';
import CollaboratorCursors, {
  type RemoteSelection,
  type SelectionOffsets,
} from './plugins/collaborator-cursors';
import theme from './editor-theme';
import {
  $convertFromEnhancedMarkdownString,
  $convertToEnhancedMarkdownString,
  CORE_TRANSFORMERS,
  type Transformer,
} from './markdown';
import nodes from './nodes';

// Direct CSS import (more reliable than @import in App.css)
import './editor-theme.css';

// Updates that import externally-provided content carry this tag so
// ChangeListener can skip them — onChange should only fire for user edits.
const ExternalContentSyncTag = 'external-content-sync';

interface Props {
  content: string;
  onChange?: (markdown: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  onToggleSource?: () => void;
  showSource?: boolean;
  onWikiLinkClick?: (pageType: WikiPageType, slug: string) => void;
  toolbar?: ReactNode;
  toolbarPosition?: 'top' | 'bottom';
  editorLabel?: string;
  sharedMarkdown?: Y.Text;
  remoteSelections?: RemoteSelection[];
  onSelectionChange?: (selection: SelectionOffsets | null) => void;
}

function InitialContentPlugin({
  content,
  transformers,
}: {
  content: string;
  transformers: Transformer[];
}) {
  const [editor] = useLexicalComposerContext();
  const seeded = useRef(false);

  useEffect(() => {
    // Seed ONCE on mount. Subsequent external content changes are handled by ContentSyncPlugin.
    if (seeded.current) return;
    seeded.current = true;

    editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        if (content && content.trim()) {
          $convertFromEnhancedMarkdownString(content, transformers);
        } else {
          root.append($createParagraphNode());
        }
      },
      { tag: ExternalContentSyncTag },
    );
    // oxlint-disable-next-line react/exhaustive-deps
  }, [editor]);

  return null;
}

function ContentSyncPlugin({
  content,
  transformers,
}: {
  content: string;
  transformers: Transformer[];
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    editor.update(
      () => {
        const currentMarkdown = $convertToEnhancedMarkdownString(transformers);
        if (currentMarkdown === content) return;

        const root = $getRoot();
        root.clear();
        if (content && content.trim()) {
          $convertFromEnhancedMarkdownString(content, transformers);
        } else {
          root.append($createParagraphNode());
        }
      },
      { tag: ExternalContentSyncTag },
    );
  }, [content, editor, transformers]);

  return null;
}

function ChangeListener({
  onChange,
  transformers,
}: {
  onChange?: (md: string) => void;
  transformers: Transformer[];
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!onChange) return;
    const removeListener = editor.registerUpdateListener(
      ({ dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has(ExternalContentSyncTag)) return;
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
        const markdown = editor.read(() =>
          $convertToEnhancedMarkdownString(transformers),
        );
        onChange(markdown);
      },
    );
    return removeListener;
  }, [editor, onChange, transformers]);

  return null;
}

function SharedMarkdownPlugin({
  text,
  transformers,
}: {
  text: Y.Text;
  transformers: Transformer[];
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const undo = new Y.UndoManager(text, { trackedOrigins: new Set([editor]) });
    const unregisterUndo = editor.registerCommand(
      UNDO_COMMAND,
      () => {
        undo.undo();
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );
    const unregisterRedo = editor.registerCommand(
      REDO_COMMAND,
      () => {
        undo.redo();
        return true;
      },
      COMMAND_PRIORITY_EDITOR,
    );
    function applySharedContent() {
      const focused = editor.getRootElement()?.contains(document.activeElement);
      editor.update(
        () => {
          const markdown = text.toString();
          if ($convertToEnhancedMarkdownString(transformers) === markdown)
            return;
          const root = $getRoot();
          const oldNodes = root.getAllTextNodes();
          const selection = $getSelection();
          const offsets =
            focused &&
            $isRangeSelection(selection) &&
            selection.anchor.type === 'text' &&
            selection.focus.type === 'text'
              ? [selection.anchor, selection.focus].map((point) => {
                  const index = oldNodes.findIndex(
                    (node) => node.getKey() === point.key,
                  );
                  return index < 0
                    ? 0
                    : oldNodes
                        .slice(0, index)
                        .reduce(
                          (total, node) => total + node.getTextContentSize(),
                          0,
                        ) + point.offset;
                })
              : null;
          const oldText = offsets
            ? oldNodes.map((node) => node.getTextContent()).join('')
            : '';
          root.clear();
          if (markdown.trim())
            $convertFromEnhancedMarkdownString(markdown, transformers);
          else root.append($createParagraphNode());
          if (offsets) {
            const newNodes = root.getAllTextNodes();
            const newText = newNodes
              .map((node) => node.getTextContent())
              .join('');
            const changes = diffChars(oldText, newText, { timeout: 50 });
            const mapped = offsets.map((offset) => {
              let before = 0;
              let after = 0;
              for (const change of changes ?? []) {
                const length = change.value.length;
                if (change.added) after += length;
                else {
                  if (offset < before + length)
                    return after + (change.removed ? 0 : offset - before);
                  before += length;
                  if (!change.removed) after += length;
                }
              }
              return changes ? after : Math.min(offset, newText.length);
            });
            if (newNodes.length) {
              const restored = $createRangeSelection();
              [restored.anchor, restored.focus].forEach((point, index) => {
                let remaining = mapped[index];
                for (const node of newNodes) {
                  const length = node.getTextContentSize();
                  if (remaining <= length || node === newNodes.at(-1)) {
                    point.set(
                      node.getKey(),
                      Math.min(remaining, length),
                      'text',
                    );
                    break;
                  }
                  remaining -= length;
                }
              });
              $setSelection(restored);
            }
          }
        },
        { tag: ExternalContentSyncTag, discrete: true },
      );
    }
    applySharedContent();
    const observe = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
      if (transaction.origin !== editor) applySharedContent();
    };
    text.observe(observe);
    const unregister = editor.registerUpdateListener(
      ({ editorState, tags, dirtyElements, dirtyLeaves }) => {
        if (
          tags.has(ExternalContentSyncTag) ||
          (!dirtyElements.size && !dirtyLeaves.size)
        )
          return;
        const markdown = editorState.read(() =>
          $convertToEnhancedMarkdownString(transformers),
        );
        updateSharedText(text, markdown, editor);
      },
    );
    return () => {
      unregister();
      unregisterUndo();
      unregisterRedo();
      undo.destroy();
      text.unobserve(observe);
    };
  }, [editor, text, transformers]);
  return null;
}

function EditablePlugin({ readOnly }: { readOnly: boolean }) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => editor.setEditable(!readOnly), [editor, readOnly]);
  return null;
}

import FloatingSelectionToolbar from './plugins/floating-selection-toolbar';
import TableActionsPlugin from './plugins/table-actions-plugin';
import ToolbarPlugin from './plugins/toolbar-plugin';
import { WikiLinkClickPlugin } from './plugins/wiki-link-click-plugin';

export default function LexicalEditor({
  content,
  onChange,
  readOnly = false,
  placeholder = 'Start writing...',
  onToggleSource,
  showSource = false,
  onWikiLinkClick,
  toolbar,
  toolbarPosition = 'top',
  editorLabel,
  sharedMarkdown,
  remoteSelections,
  onSelectionChange,
}: Props): JSX.Element {
  const transformers = useMemo(() => CORE_TRANSFORMERS, []);

  const initialConfig = useMemo(
    () => ({
      namespace: 'LlmWikiEditor',
      nodes: [...nodes],
      theme,
      editable: !readOnly,
      onError: (error: Error) => {
        console.error('[LexicalEditor] Error:', error);
      },
    }),
    [readOnly],
  );

  return (
    <div className="nimbalyst-editor">
      <div className="editor-shell">
        <LexicalComposer initialConfig={initialConfig}>
          <div className="editor-container">
            <EditablePlugin readOnly={readOnly} />
            {toolbarPosition === 'top' &&
              (toolbar ?? (
                <ToolbarPlugin
                  onToggleSource={onToggleSource || (() => {})}
                  showSource={showSource}
                />
              ))}
            {sharedMarkdown ? (
              <SharedMarkdownPlugin
                text={sharedMarkdown}
                transformers={transformers}
              />
            ) : (
              <>
                <InitialContentPlugin
                  content={content}
                  transformers={transformers}
                />
                <ContentSyncPlugin
                  content={content}
                  transformers={transformers}
                />
                <ChangeListener
                  onChange={onChange}
                  transformers={transformers}
                />
              </>
            )}
            <FloatingSelectionToolbar />
            <RichTextPlugin
              contentEditable={
                <div className="nim-editor-scroller">
                  <div className="nim-editor">
                    <ContentEditable
                      placeholder={placeholder}
                      ariaLabel={editorLabel}
                    />
                  </div>
                </div>
              }
              ErrorBoundary={LexicalErrorBoundary}
            />
            {sharedMarkdown && remoteSelections && onSelectionChange && (
              <CollaboratorCursors
                text={sharedMarkdown}
                selections={remoteSelections}
                onSelectionChange={onSelectionChange}
              />
            )}
            {!sharedMarkdown && <HistoryPlugin />}
            <MarkdownShortcutPlugin transformers={transformers} />
            <ListPlugin />
            <LinkPlugin />
            <WikiLinkClickPlugin onWikiLinkClick={onWikiLinkClick} />
            <HashtagPlugin />
            <TablePlugin />
            <TableActionsPlugin />
            {toolbarPosition === 'bottom' && toolbar}
          </div>
        </LexicalComposer>
      </div>
    </div>
  );
}
