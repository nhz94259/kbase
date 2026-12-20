import { w } from '@/locales/workspace-language';
import { AuthenticatedImg } from '@/components/image';
import { Button } from '@/components/ui/button';
import { IDocumentInfo } from '@/interfaces/database/document';
import { cn } from '@/lib/utils';
import {
  documentRequestError,
  listWorkspaceDocumentChunks,
  type WorkspaceMarkdown,
  workspaceImageUrl,
} from '@/services/knowledge-workspace-document-service';
import { formatFileSize } from '@/utils/common-util';
import { useInfiniteQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  AlignLeft,
  CircleX,
  FileText,
  Image,
  Layers,
  LoaderCircle,
  LockKeyhole,
  MessageCircle,
  PanelRight,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { EmptyState } from '../shared/components';
import {
  DocumentFilePreview,
  supportsOriginalPreview,
} from './document-file-preview';
import { DocumentStatus } from './document-list';
import { MarkdownBody } from './markdown-document';
import { canEdit, type Library } from '../shared/model';
import { DocumentDiscussion } from './document-discussion';
import { DocumentOutline } from './document-outline';
import { WorkspaceShareDialog } from '../shared/share-dialog';

const ContentPageSize = 30;

function IndexedContent({
  library,
  document,
  userId,
  showChunks,
}: {
  library: Library;
  document: IDocumentInfo;
  userId: string;
  showChunks: boolean;
}) {
  const content = useInfiniteQuery({
    queryKey: [
      'workspace-document-content',
      userId,
      library.teamId,
      library.id,
      document.id,
      document.revision,
      document.update_date,
      document.chunk_count,
    ],
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      listWorkspaceDocumentChunks(
        library.teamId,
        library.id,
        document.id,
        pageParam,
        ContentPageSize,
      ),
    getNextPageParam: (lastPage, pages) =>
      pages.reduce((n, page) => n + page.chunks.length, 0) < lastPage.total &&
      lastPage.chunks.length
        ? pages.length + 1
        : undefined,
    enabled: document.chunk_count > 0,
    gcTime: 0,
  });
  if (!document.chunk_count) {
    return (
      <EmptyState
        icon={FileText}
        title={w('暂无可阅读的召回片段')}
        description={w(
          document.progress_msg || '文档完成解析和索引后将在这里显示片段。',
        )}
      />
    );
  }
  if (content.isPending)
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-text-secondary">
        <LoaderCircle className="size-4 animate-spin" />
        {' ' + w('正在读取文档…') + ' '}
      </div>
    );
  if (content.isError)
    return (
      <EmptyState
        icon={CircleX}
        title={w('无法读取文档')}
        description={documentRequestError(content.error)}
        action={
          <Button onClick={() => void content.refetch()}>{w('重试')}</Button>
        }
      />
    );
  const chunks = content.data.pages.flatMap((page) => page.chunks);
  return (
    <div className="space-y-4">
      {chunks.map((chunk, index) => (
        <section
          key={chunk.chunk_id}
          className={cn(
            'space-y-3',
            showChunks ? 'rounded-md border border-border-button p-4' : 'pb-2',
          )}
        >
          {showChunks && (
            <div className="flex items-center gap-2 text-xs font-medium text-text-secondary">
              <span className="rounded bg-bg-card px-2 py-1">
                {w('片段') + ' '}
                {index + 1}
              </span>
              {chunk.page != null && (
                <span>
                  {w('第') + ' '}
                  {chunk.page}
                  {' ' + w('页')}
                </span>
              )}
            </div>
          )}
          <div className="whitespace-pre-wrap break-words text-[15px] leading-7">
            {chunk.content}
          </div>
          {!!chunk.image_refs?.length && (
            <div className="grid gap-3 sm:grid-cols-2">
              {chunk.image_refs.map((ref) => (
                <figure
                  key={ref.image_id + '-' + ref.text_offset}
                  className="min-w-0 rounded-md border border-border-button p-3"
                >
                  <AuthenticatedImg
                    src={workspaceImageUrl(ref.image_id)}
                    alt={ref.caption || w('文档关联图片')}
                    className="mx-auto max-h-72 w-full object-contain"
                    fallback={
                      <div className="flex min-h-24 items-center justify-center gap-2 text-xs text-text-secondary">
                        <Image className="size-4" />
                        {' ' + w('关联图片') + ' '}
                      </div>
                    }
                    loading="lazy"
                  />
                  <figcaption className="mt-2 break-words text-xs text-text-secondary">
                    {ref.caption || w('关联图片')}
                    {ref.page != null &&
                      ' ' + w('· 第') + ' ' + ref.page + ' ' + w('页')}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </section>
      ))}
      {content.hasNextPage && (
        <Button
          variant="outline"
          onClick={() => void content.fetchNextPage()}
          loading={content.isFetchingNextPage}
        >
          {w('继续阅读（')}
          {chunks.length} / {content.data.pages[0].total}）
        </Button>
      )}
    </div>
  );
}

export function DocumentReader({
  library,
  document,
  userId,
  authoredMarkdown,
  onEdit,
}: {
  library: Library;
  document: IDocumentInfo;
  userId: string;
  authoredMarkdown?: WorkspaceMarkdown;
  onEdit?: () => void;
}) {
  const [tab, setTab] = useState<'body' | 'index'>('body');
  const [sharing, setSharing] = useState(false);
  const [showOutline, setShowOutline] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const commentsRef = useRef<HTMLDivElement>(null);
  function jumpToComments() {
    commentsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  const title = authoredMarkdown?.title ?? document.name;
  const originalPreview =
    !document.authored && supportsOriginalPreview(document);
  const path = document.parent_path || document.location;
  const updated = dayjs(document.update_date || document.create_date).format(
    'YYYY-MM-DD HH:mm',
  );

  function showBody() {
    setTab('body');
  }
  function showIndex() {
    setTab('index');
  }

  return (
    <div className="min-w-0">
      <header className="sticky top-0 z-20 flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-border-button bg-bg-base px-4 py-2 sm:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium" title={title}>
            {title}
          </span>
          <LockKeyhole
            className="size-3.5 shrink-0 text-text-secondary"
            aria-label={w('仅授权成员可访问')}
          />
        </div>
        <div
          className="flex shrink-0 flex-wrap items-center gap-1.5"
          role="group"
          aria-label={w('文档操作')}
        >
          <Button
            variant="outline"
            size="sm"
            className="h-9 px-4"
            onClick={() => setSharing(true)}
          >
            {w('分享') + ' '}
          </Button>
          {canEdit(library) && (
            <span
              title={
                onEdit ? w('编辑正文') : w('此文件格式或体积不支持在线编辑')
              }
            >
              <Button
                variant="accent"
                size="sm"
                className="h-9 px-4 dark:text-bg-base"
                onClick={onEdit}
                disabled={!onEdit}
              >
                {w('编辑') + ' '}
              </Button>
            </span>
          )}
          <div className="ml-1 flex items-center rounded-lg border border-border-button p-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              title={w('查看评论')}
              aria-label={w('查看评论')}
              onClick={jumpToComments}
            >
              <MessageCircle className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title={showOutline ? w('收起右侧导航') : w('展开右侧导航')}
              aria-label={showOutline ? w('收起右侧导航') : w('展开右侧导航')}
              aria-pressed={showOutline}
              onClick={() => setShowOutline((value) => !value)}
            >
              <PanelRight className="size-4" />
            </Button>
          </div>
        </div>
      </header>
      <div
        className={cn(
          'mx-auto flex min-h-[calc(100vh-64px)] w-full max-w-[1200px] flex-col-reverse items-stretch gap-8 px-5 pb-36 pr-16 pt-10 sm:px-10 xl:gap-12',
          showOutline &&
            'lg:grid lg:grid-cols-[minmax(0,1fr)_160px] lg:items-start xl:grid-cols-[minmax(0,1fr)_188px]',
        )}
      >
        <article className="min-w-0">
          <div className="mb-8">
            {path && (
              <p className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-text-secondary">
                <FileText className="size-3.5" />
                <span className="break-all">{path.replaceAll('/', ' / ')}</span>
              </p>
            )}
            <h1 className="break-words text-[34px] font-semibold leading-[1.3] tracking-tight text-text-primary">
              {title}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-text-secondary">
              <span>
                {w('更新于') + ' '}
                {updated}
              </span>
              <span className="h-3 w-px bg-border-button" />
              <span>
                {document.authored
                  ? w('在线文档')
                  : document.suffix.toUpperCase() + ' ' + w('文件')}
              </span>
              <span>{formatFileSize(document.size)}</span>
              <span aria-hidden className="h-3 w-px bg-border-button" />
              <div
                className="flex items-center gap-1"
                role="group"
                aria-label={w('文档内容视图')}
              >
                {tab === 'index' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={showBody}
                  >
                    <AlignLeft className="size-3.5" />
                    {' ' + w('正文') + ' '}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'h-7 gap-1.5 px-2 text-xs text-text-secondary',
                    tab === 'index' &&
                      'bg-accent-primary/10 text-accent-primary',
                  )}
                  aria-pressed={tab === 'index'}
                  onClick={showIndex}
                >
                  <Layers className="size-3.5" />
                  {' ' + w('召回片段')}{' '}
                  <span className="tabular-nums">{document.chunk_count}</span>
                </Button>
              </div>
            </div>
          </div>
          <div ref={bodyRef} className="scroll-mt-20 min-w-0">
            {tab === 'body' ? (
              authoredMarkdown ? (
                authoredMarkdown.content.trim() ? (
                  <MarkdownBody content={authoredMarkdown.content} />
                ) : (
                  <EmptyState
                    icon={FileText}
                    title={w('这是一篇空白文档')}
                    description={w('在编辑页面开始编写正文。')}
                    action={
                      onEdit && (
                        <Button
                          variant="accent"
                          className="dark:text-bg-base"
                          onClick={onEdit}
                        >
                          {w('开始编辑') + ' '}
                        </Button>
                      )
                    }
                  />
                )
              ) : originalPreview ? (
                <DocumentFilePreview
                  key={document.id}
                  document={document}
                  library={library}
                  userId={userId}
                  onIndex={showIndex}
                />
              ) : (
                <div className="space-y-4">
                  <p className="text-xs text-text-secondary">
                    {w('解析预览 · 可下载原文件查看完整格式') + ' '}
                  </p>
                  <IndexedContent
                    library={library}
                    document={document}
                    userId={userId}
                    showChunks={false}
                  />
                </div>
              )
            ) : (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-y border-border-button py-4 text-sm text-text-secondary">
                  <DocumentStatus document={document} />
                  <span>
                    {w('片段')}{' '}
                    <strong className="ml-1 font-semibold text-text-primary">
                      {document.chunk_count}
                    </strong>
                  </span>
                  <span>
                    {w('图片')}{' '}
                    <strong className="ml-1 font-semibold text-text-primary">
                      {document.image_count ?? 0}
                    </strong>
                  </span>
                  {!!document.revision && (
                    <span>
                      {w('修订版本')}{' '}
                      <strong className="ml-1 font-semibold text-text-primary">
                        {document.revision}
                      </strong>
                    </span>
                  )}
                </div>
                <IndexedContent
                  library={library}
                  document={document}
                  userId={userId}
                  showChunks
                />
              </div>
            )}
          </div>
          <DocumentDiscussion
            library={library}
            documentId={document.id}
            userId={userId}
            updated={updated}
            commentsRef={commentsRef}
          />
        </article>
        {showOutline && (
          <DocumentOutline
            bodyRef={bodyRef}
            title={title}
            onHide={() => setShowOutline(false)}
          />
        )}
      </div>
      {sharing && (
        <WorkspaceShareDialog
          library={library}
          documentId={document.id}
          title={title}
          onClose={() => setSharing(false)}
        />
      )}
    </div>
  );
}
