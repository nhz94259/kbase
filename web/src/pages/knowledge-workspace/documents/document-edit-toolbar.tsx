import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { $createCodeNode } from '@lexical/code';
import { TOGGLE_LINK_COMMAND } from '@lexical/link';
import {
  INSERT_ORDERED_LIST_COMMAND,
  INSERT_UNORDERED_LIST_COMMAND,
} from '@lexical/list';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  $createHeadingNode,
  $createQuoteNode,
  $isHeadingNode,
} from '@lexical/rich-text';
import { $setBlocksType } from '@lexical/selection';
import { INSERT_TABLE_COMMAND } from '@lexical/table';
import {
  $createParagraphNode,
  $getSelection,
  $getNodeByKey,
  $getRoot,
  $isRangeSelection,
  $setSelection,
  FORMAT_TEXT_COMMAND,
  REDO_COMMAND,
  UNDO_COMMAND,
  type TextFormatType,
  type RangeSelection,
} from 'lexical';
import {
  Bold,
  ChevronDown,
  Code2,
  Heading1,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Link2,
  Smile,
  Pilcrow,
  Quote,
  Plus,
  Redo2,
  Strikethrough,
  Table2,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export function DocumentEditToolbar({
  disabled = false,
  compact = false,
}: {
  disabled?: boolean;
  compact?: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const [formats, setFormats] = useState<TextFormatType[]>([]);
  const [blockLabel, setBlockLabel] = useState('正文');
  const lastSelection = useRef<RangeSelection | null>(null);
  const menuAction = useRef(false);
  useEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          const selection = $getSelection();
          if ($isRangeSelection(selection)) {
            lastSelection.current = selection.clone();
            const topLevel = selection.anchor.getNode().getTopLevelElement();
            setBlockLabel(
              $isHeadingNode(topLevel)
                ? topLevel.getTag() === 'h1'
                  ? '一级标题'
                  : '二级标题'
                : '正文',
            );
          }
          const formatTypes: TextFormatType[] = [
            'bold',
            'italic',
            'strikethrough',
            'code',
          ];
          setFormats(
            $isRangeSelection(selection)
              ? formatTypes.filter((format) => selection.hasFormat(format))
              : [],
          );
        });
      }),
    [editor],
  );

  function block(kind: 'paragraph' | 'h1' | 'h2' | 'quote' | 'code') {
    editor.update(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection)) return;
      switch (kind) {
        case 'paragraph':
          $setBlocksType(selection, $createParagraphNode);
          break;
        case 'h1':
        case 'h2':
          $setBlocksType(selection, () => $createHeadingNode(kind));
          break;
        case 'quote':
          $setBlocksType(selection, $createQuoteNode);
          break;
        case 'code':
          $setBlocksType(selection, $createCodeNode);
          break;
      }
    });
    editor.focus();
  }

  const formatActions: {
    label: string;
    Icon: LucideIcon;
    format: TextFormatType;
  }[] = [
    { label: '加粗', Icon: Bold, format: 'bold' },
    { label: '斜体', Icon: Italic, format: 'italic' },
    { label: '删除线', Icon: Strikethrough, format: 'strikethrough' },
    { label: '行内代码', Icon: Code2, format: 'code' },
  ];
  const groups = [
    [
      {
        label: '撤销',
        Icon: Undo2,
        run: () => editor.dispatchCommand(UNDO_COMMAND, undefined),
      },
      {
        label: '重做',
        Icon: Redo2,
        run: () => editor.dispatchCommand(REDO_COMMAND, undefined),
      },
    ],
    [
      { label: '正文', Icon: Pilcrow, run: () => block('paragraph') },
      { label: '一级标题', Icon: Heading1, run: () => block('h1') },
      { label: '二级标题', Icon: Heading2, run: () => block('h2') },
    ],
    formatActions.map(({ label, Icon, format }) => ({
      label,
      Icon,
      active: formats.includes(format),
      run: () => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format),
    })),
    [
      {
        label: '无序列表',
        Icon: List,
        run: () =>
          editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined),
      },
      {
        label: '有序列表',
        Icon: ListOrdered,
        run: () =>
          editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined),
      },
      { label: '引用', Icon: Quote, run: () => block('quote') },
      { label: '代码块', Icon: Code2, run: () => block('code') },
      {
        label: '插入表格',
        Icon: Table2,
        run: () =>
          editor.dispatchCommand(INSERT_TABLE_COMMAND, {
            rows: '3',
            columns: '3',
            includeHeaders: true,
          }),
      },
    ],
  ] as {
    label: string;
    Icon: LucideIcon;
    active?: boolean;
    run: () => void;
  }[][];

  const visibleGroups = compact
    ? ([
        groups[2].filter((action) => action.label === '加粗'),
        [groups[3][1], groups[3][0]],
        [
          {
            label: '插入链接',
            Icon: Link2,
            run: () => {
              const url = window.prompt(w('输入链接地址'));
              if (url && /^(https?:\/\/|mailto:)/i.test(url))
                editor.dispatchCommand(TOGGLE_LINK_COMMAND, url);
            },
          },
          {
            label: '插入表情',
            Icon: Smile,
            run: () =>
              editor.update(() => {
                const selection = $getSelection();
                if ($isRangeSelection(selection)) selection.insertText('🙂');
              }),
          },
        ],
      ] as typeof groups)
    : groups;

  function preserveSelection(event: React.MouseEvent) {
    event.preventDefault();
  }
  function runMenuAction(run: () => void) {
    menuAction.current = true;
    editor.update(
      () => {
        const saved = lastSelection.current;
        if (
          saved &&
          $getNodeByKey(saved.anchor.key) &&
          $getNodeByKey(saved.focus.key)
        ) {
          $setSelection(saved.clone());
        } else {
          $getRoot().selectEnd();
        }
      },
      { discrete: true },
    );
    run();
  }
  function restoreEditorFocus(event: Event) {
    if (menuAction.current) {
      event.preventDefault();
      menuAction.current = false;
      editor.focus();
    }
  }
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-y-1 bg-bg-base px-2 py-2 sm:px-3',
        !compact && 'border-b border-border-button',
      )}
      role="group"
      aria-label={w('文档格式工具栏')}
    >
      {compact && (
        <div className="flex shrink-0 items-center gap-1.5 px-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="accent"
                size="icon-sm"
                disabled={disabled}
                className="size-6 rounded-full dark:text-bg-base"
                aria-label={w('插入内容')}
                title={w('插入内容')}
              >
                <Plus className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              onCloseAutoFocus={restoreEditorFocus}
            >
              {groups[3].slice(2).map(({ label, Icon, run }) => (
                <DropdownMenuItem
                  key={label}
                  justifyBetween={false}
                  onSelect={() => runMenuAction(run)}
                >
                  <Icon /> {w(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2"
                disabled={disabled}
                title={w('段落样式')}
                aria-label={w('段落样式')}
              >
                {w(blockLabel)} <ChevronDown className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              onCloseAutoFocus={restoreEditorFocus}
            >
              {groups[1].map(({ label, Icon, run }) => (
                <DropdownMenuItem
                  key={label}
                  justifyBetween={false}
                  onSelect={() => runMenuAction(run)}
                >
                  <Icon /> {w(label)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {visibleGroups.map((group, index) => (
        <div
          key={group[0].label}
          className={cn(
            'flex items-center gap-0.5 px-1',
            !compact && index > 0 && 'border-l border-border-button',
          )}
        >
          {group.map(({ label, Icon, run, active }) => (
            <Button
              key={label}
              type="button"
              variant="ghost"
              size="icon-sm"
              title={w(label)}
              aria-label={w(label)}
              aria-pressed={active}
              disabled={disabled}
              className={cn(
                active && 'bg-accent-primary/10 text-accent-primary',
              )}
              onMouseDown={preserveSelection}
              onClick={run}
            >
              <Icon className="size-4" strokeWidth={1.8} />
            </Button>
          ))}
        </div>
      ))}
    </div>
  );
}
