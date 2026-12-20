import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import type { IDocumentInfo } from '@/interfaces/database/document';
import { cn } from '@/lib/utils';
import { ChevronRight, MoreHorizontal } from 'lucide-react';
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ForwardedRef,
  useContext,
} from 'react';
import {
  adjustMoveIndex,
  type MoveHandler,
  type NodeApi,
  type NodeRendererProps,
  type RowRendererProps,
  Tree,
  type TreeApi,
} from 'react-arborist';
import type { DirectoryAction } from './directory-dialog';

export type DirectoryNode =
  | {
      id: string;
      name: string;
      path: string;
      kind: 'group';
      children: DirectoryNode[];
    }
  | {
      id: string;
      name: string;
      path: string;
      kind: 'document';
      document: IDocumentInfo;
    };

export type DirectoryMenuTarget = {
  parentPath: string;
  action?: DirectoryAction;
  file?: { id: string; name: string };
  expand?: () => void;
};

export type DirectoryMenuEvent =
  | MouseEvent<HTMLElement>
  | KeyboardEvent<HTMLElement>;
export type OpenDirectoryMenu = (
  event: DirectoryMenuEvent,
  target: DirectoryMenuTarget,
) => void;

export type DirectoryNodeMove = {
  nodeId: string;
  parentPath: string;
  orderedIds: string[];
};

function documentTitle(document: IDocumentInfo) {
  return document.authored
    ? document.name.replace(/\.md$/i, '')
    : document.name;
}

export function buildDirectory(
  documents: IDocumentInfo[],
  groups: string[],
  order: Record<string, number>,
) {
  const root: DirectoryNode[] = [];
  const folders = new Map<string, Extract<DirectoryNode, { kind: 'group' }>>();
  function ensureFolder(path: string): DirectoryNode[] {
    if (!path) return root;
    const existing = folders.get(path);
    if (existing) return existing.children;
    const segments = path.split('/');
    const name = segments.pop()!;
    const parent = ensureFolder(segments.join('/'));
    const folder: Extract<DirectoryNode, { kind: 'group' }> = {
      id: 'g:' + path,
      name,
      path,
      kind: 'group',
      children: [],
    };
    parent.push(folder);
    folders.set(path, folder);
    return folder.children;
  }
  for (const path of groups) ensureFolder(path);
  for (const document of documents) {
    const path = document.parent_path || document.location || '';
    ensureFolder(path).push({
      id: 'd:' + document.id,
      kind: 'document',
      name: documentTitle(document),
      path,
      document,
    });
  }
  function sort(nodes: DirectoryNode[]) {
    nodes.sort((a, b) => {
      const aPosition = order[a.id];
      const bPosition = order[b.id];
      if (aPosition !== undefined || bPosition !== undefined) {
        return (
          (aPosition ?? Number.MAX_SAFE_INTEGER) -
            (bPosition ?? Number.MAX_SAFE_INTEGER) ||
          a.name.localeCompare(b.name, 'zh-CN')
        );
      }
      return (
        Number(a.kind === 'document') - Number(b.kind === 'document') ||
        a.name.localeCompare(b.name, 'zh-CN')
      );
    });
    for (const node of nodes) if (node.kind === 'group') sort(node.children);
  }
  sort(root);
  return root;
}

export function isMenuKey(event: KeyboardEvent<HTMLElement>) {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

const DirectoryActions = createContext<{
  editable: boolean;
  onMenu: OpenDirectoryMenu;
} | null>(null);

function useDirectoryActions() {
  const actions = useContext(DirectoryActions);
  if (!actions) throw new Error('Missing directory actions');
  return actions;
}

function menuTarget(node: NodeApi<DirectoryNode>): DirectoryMenuTarget {
  const item = node.data;
  if (item.kind === 'group') {
    return {
      parentPath: item.path,
      action: { kind: 'group', path: item.path, name: item.name },
      expand: () => node.open(),
    };
  }
  return {
    parentPath: item.path,
    action: {
      kind: 'document',
      id: item.document.id,
      name: item.name,
      path: item.path,
    },
    file: { id: item.document.id, name: item.document.name },
  };
}

function DirectoryRow({
  node,
  attrs,
  innerRef,
  children,
}: RowRendererProps<DirectoryNode>) {
  const { editable, onMenu } = useDirectoryActions();
  const canOpenMenu = editable || node.data.kind === 'document';
  function openMenu(event: DirectoryMenuEvent) {
    if (canOpenMenu) onMenu(event, menuTarget(node));
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (isMenuKey(event)) openMenu(event);
    else if (event.key === 'Enter' && event.target === event.currentTarget) {
      event.preventDefault();
      event.stopPropagation();
      node.activate();
    }
  }
  return (
    <div
      {...attrs}
      ref={innerRef}
      onFocus={(event) => event.stopPropagation()}
      onClick={node.handleClick}
      onContextMenu={canOpenMenu ? openMenu : undefined}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

function DirectoryRowContent({
  node,
  style,
  dragHandle,
  preview,
}: NodeRendererProps<DirectoryNode>) {
  const { editable, onMenu } = useDirectoryActions();
  const item = node.data;
  const folder = item.kind === 'group';

  function openMenu(event: DirectoryMenuEvent) {
    onMenu(event, menuTarget(node));
  }
  function activate(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    node.handleClick(event);
  }
  function handleMenuKey(event: KeyboardEvent<HTMLElement>) {
    if (isMenuKey(event)) openMenu(event);
  }
  const canOpenMenu = editable || !folder;

  return (
    <div
      ref={dragHandle}
      style={style}
      className={cn(
        'group flex h-full min-w-0 items-center gap-0.5 rounded-md',
        node.isSelected && 'bg-bg-card',
        node.willReceiveDrop &&
          'bg-accent-primary/15 ring-1 ring-inset ring-accent-primary/50',
        node.isDragging && 'opacity-50',
      )}
    >
      <Button
        variant="ghost"
        onClick={activate}
        onKeyDown={canOpenMenu ? handleMenuKey : undefined}
        aria-label={
          folder ? item.name : w('阅读文档 {{v0}}', { v0: item.name })
        }
        aria-expanded={folder ? node.isOpen : undefined}
        aria-current={!folder && node.isSelected ? 'page' : undefined}
        className={cn(
          'h-9 min-w-0 flex-1 cursor-default justify-start gap-1.5 px-2 text-left text-sm font-normal text-text-primary',
          node.isSelected &&
            'font-medium text-text-primary hover:bg-transparent',
        )}
      >
        {folder ? (
          <ChevronRight
            className={cn('size-3.5 shrink-0', node.isOpen && 'rotate-90')}
          />
        ) : (
          <span aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate" title={item.name}>
          {item.name}
        </span>
      </Button>
      {canOpenMenu && !preview && (
        <Button
          variant="ghost"
          size="icon-sm"
          title={folder ? w('分组操作') : w('文档操作')}
          aria-label={w(folder ? '分组操作 {{v0}}' : '文档操作 {{v0}}', {
            v0: item.name,
          })}
          aria-haspopup="menu"
          onClick={openMenu}
          onKeyDown={handleMenuKey}
          className="shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        >
          <MoreHorizontal className="size-4" />
        </Button>
      )}
    </div>
  );
}

export function DirectoryTree({
  treeRef,
  nodes,
  selectedId,
  editable,
  canDrag,
  search,
  onOpenDocument,
  onMenu,
  onMove,
}: {
  treeRef?: ForwardedRef<TreeApi<DirectoryNode> | undefined>;
  nodes: DirectoryNode[];
  selectedId: string;
  editable: boolean;
  canDrag: boolean;
  search: string;
  onOpenDocument: (id: string) => void;
  onMenu: OpenDirectoryMenu;
  onMove: (move: DirectoryNodeMove) => Promise<void>;
}) {
  function activate(node: NodeApi<DirectoryNode>) {
    if (node.data.kind === 'group') node.toggle();
    else onOpenDocument(node.data.document.id);
  }
  const handleMove: MoveHandler<DirectoryNode> = async ({
    dragIds,
    dragNodes,
    parentId,
    parentNode,
    index,
  }) => {
    if (!canDrag || dragNodes.length !== 1) return;
    const moved = dragNodes[0].data;
    const parentPath =
      parentId && parentNode?.data.kind === 'group' ? parentNode.data.path : '';
    const siblings =
      parentId && parentNode
        ? (parentNode.children?.map((node) => node.id) ?? [])
        : nodes.map((node) => node.id);
    const to = adjustMoveIndex({ index, dragIds, siblingIds: siblings });
    const orderedIds = siblings.filter((id) => id !== moved.id);
    const movedId =
      moved.kind === 'group'
        ? 'g:' + (parentPath ? parentPath + '/' : '') + moved.name
        : moved.id;
    orderedIds.splice(to, 0, movedId);
    await onMove({ nodeId: moved.id, parentPath, orderedIds });
  };

  return (
    <DirectoryActions.Provider value={{ editable, onMenu }}>
      <div className="min-h-0 min-w-0 flex-1">
        <Tree<DirectoryNode>
          ref={treeRef}
          data={nodes}
          width="100%"
          height="100%"
          rowHeight={36}
          indent={16}
          selection={selectedId ? 'd:' + selectedId : undefined}
          openByDefault
          disableEdit
          disableMultiSelection
          disableDrag={!canDrag}
          disableDrop={!canDrag}
          onActivate={activate}
          onMove={handleMove}
          renderRow={DirectoryRow}
          searchTerm={search || undefined}
          searchMatch={() => true}
          aria-label={w('知识库文档树')}
        >
          {DirectoryRowContent}
        </Tree>
      </div>
    </DirectoryActions.Provider>
  );
}
