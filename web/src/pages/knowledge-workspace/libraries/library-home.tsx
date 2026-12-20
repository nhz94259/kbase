import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { DocumentSummary } from '@/services/knowledge-workspace-document-service';
import dayjs from 'dayjs';
import {
  BookOpen,
  ChevronRight,
  FileText,
  Folder,
  Link2,
  List,
  LoaderCircle,
  Settings2,
} from 'lucide-react';
import { useState } from 'react';
import type { DirectoryNode } from './directory-tree';
import type { Library } from '../shared/model';
import { WorkspaceShareDialog } from '../shared/share-dialog';

function Contents({
  nodes,
  onOpen,
  depth = 0,
}: {
  nodes: DirectoryNode[];
  onOpen: (id: string) => void;
  depth?: number;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  function toggle(id: string) {
    setClosed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  return (
    <ul
      className="space-y-0.5"
      aria-label={depth ? undefined : w('知识库内容目录')}
    >
      {nodes.map((node) => {
        const group = node.kind === 'group';
        return (
          <li key={node.id}>
            <button
              type="button"
              aria-expanded={group ? !closed.has(node.id) : undefined}
              onClick={() =>
                group ? toggle(node.id) : onOpen(node.document.id)
              }
              className="group flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-bg-card focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent-primary"
              style={{ paddingLeft: 8 + Math.min(depth, 10) * 19 }}
            >
              {group ? (
                <ChevronRight
                  className={cn(
                    'size-4 shrink-0 text-text-secondary',
                    !closed.has(node.id) && 'rotate-90',
                  )}
                />
              ) : (
                <span className="size-4 shrink-0" />
              )}
              {group ? (
                <Folder className="size-4 shrink-0 text-text-secondary" />
              ) : (
                <FileText className="size-4 shrink-0 text-text-secondary" />
              )}
              <span className="min-w-0 max-w-full truncate" title={node.name}>
                {node.name}
              </span>
              <span className="min-w-3 flex-1 border-b border-dashed border-border-button" />
              {node.kind === 'document' && (
                <time className="hidden shrink-0 text-xs tabular-nums text-text-secondary sm:block">
                  {dayjs(
                    node.document.update_date || node.document.create_date,
                  ).format('YYYY-MM-DD HH:mm')}
                </time>
              )}
              {group && (
                <span className="hidden shrink-0 text-xs text-text-secondary sm:block">
                  {node.children.length}
                  {' ' + w('项') + ' '}
                </span>
              )}
            </button>
            {group && !closed.has(node.id) && (
              <Contents
                nodes={node.children}
                onOpen={onOpen}
                depth={depth + 1}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function LibraryHome({
  library,
  tree,
  summary,
  loading,
  error,
  hasMore,
  loadingMore,
  onMore,
  onRefresh,
  onOpenDocument,
  onManage,
}: {
  library: Library;
  tree: DirectoryNode[];
  summary?: DocumentSummary;
  loading: boolean;
  error?: string;
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
  onRefresh: () => void;
  onOpenDocument: (id: string) => void;
  onManage: () => void;
}) {
  const [sharing, setSharing] = useState(false);
  return (
    <div className="min-h-full bg-bg-card px-4 py-8 sm:px-8 lg:py-12">
      <article className="mx-auto min-h-[calc(100vh-100px)] w-full max-w-[1000px] rounded-4xl border border-border-button bg-bg-base px-6 py-8 sm:px-12 sm:py-10">
        <header className="flex flex-wrap items-start justify-between gap-5">
          <div className="flex min-w-0 flex-1 items-start gap-4">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-3xl bg-accent-primary/10 text-accent-primary">
              <BookOpen className="size-7" strokeWidth={1.6} />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <h1 className="break-words text-[30px] font-semibold leading-tight tracking-tight">
                {library.name}
              </h1>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-text-secondary">
                <span>
                  <b className="mr-1 font-semibold tabular-nums text-text-primary">
                    {summary?.total ?? library.documentCount}
                  </b>
                  {w('篇文档') + ' '}
                </span>
                {summary && (
                  <span>
                    <b className="mr-1 font-semibold tabular-nums text-text-primary">
                      {summary.indexed}
                    </b>
                    {w('篇可召回') + ' '}
                  </span>
                )}
                {summary && summary.images > 0 && (
                  <span>
                    <b className="mr-1 font-semibold tabular-nums text-text-primary">
                      {summary.images}
                    </b>
                    {w('张图片') + ' '}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSharing(true)}
            >
              <Link2 />
              {' ' + w('分享') + ' '}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title={w('文档管理')}
              aria-label={w('文档管理')}
              onClick={onManage}
            >
              <Settings2 className="size-4" />
            </Button>
          </div>
        </header>
        {library.description && (
          <p className="mt-8 whitespace-pre-wrap break-words text-[15px] leading-7 text-text-secondary">
            {library.description}
          </p>
        )}
        <section className="mt-10 border-t border-border-button pt-5">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-sm font-medium">
              <List className="size-4 text-text-secondary" />
              {' ' + w('内容目录') + ' '}
            </h2>
            <Button
              variant="ghost"
              size="sm"
              className="text-xs text-text-secondary"
              onClick={onManage}
            >
              {w('文档管理') + ' '}
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
          {loading ? (
            <p className="flex items-center gap-2 p-3 text-sm text-text-secondary">
              <LoaderCircle className="size-4 animate-spin" />
              {' ' + w('正在读取目录…') + ' '}
            </p>
          ) : error ? (
            <div className="space-y-2 p-3">
              <p className="break-words text-sm text-state-error">{error}</p>
              <Button size="sm" variant="outline" onClick={onRefresh}>
                {w('重试') + ' '}
              </Button>
            </div>
          ) : tree.length ? (
            <Contents nodes={tree} onOpen={onOpenDocument} />
          ) : (
            <p className="py-12 text-center text-sm text-text-secondary">
              {w('暂无文档，可从左侧目录新建或导入。') + ' '}
            </p>
          )}
          {hasMore && (
            <Button
              className="mt-3"
              variant="ghost"
              onClick={onMore}
              loading={loadingMore}
            >
              {w('加载更多文档') + ' '}
            </Button>
          )}
        </section>
      </article>
      {sharing && (
        <WorkspaceShareDialog
          library={library}
          title={library.name}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}
