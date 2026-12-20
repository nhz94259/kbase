import { w } from '@/locales/workspace-language';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import message from '@/components/ui/message';
import { RAGFlowPagination } from '@/components/ui/ragflow-pagination';
import { cn } from '@/lib/utils';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { IngestionTaskStatus } from '@/constants/knowledge';
import { IDocumentInfo } from '@/interfaces/database/document';
import {
  documentRequestError,
  listWorkspaceDocuments,
  getWorkspaceIndexingStatus,
  reindexWorkspaceLibrary,
  startWorkspaceIngestion,
} from '@/services/knowledge-workspace-document-service';
import { formatFileSize } from '@/utils/common-util';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  CircleX,
  ChevronRight,
  FileText,
  FolderOpen,
  Image,
  LoaderCircle,
  Plus,
  LayoutGrid,
  List,
} from 'lucide-react';
import { useState } from 'react';
import {
  EmptyState,
  FileName,
  PageHeading,
  SearchInput,
} from '../shared/components';
import {
  belongsToScope,
  ImportStatus,
  useImportQueue,
} from '../ingestion/import-state';
import {
  canEdit,
  type Library,
  type Team,
  useWorkspace,
} from '../shared/model';

function LibraryRow({
  library,
  onOpen,
}: {
  library: Library;
  onOpen: (id: string) => void;
}) {
  function handleOpen() {
    onOpen(library.id);
  }
  return (
    <TableRow>
      <TableCell className="py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-primary/10 text-accent-primary">
            <BookOpen className="size-5" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <TruncatedText
              className="truncate font-semibold"
              tooltip={library.name}
            >
              {library.name}
            </TruncatedText>
            {library.description && (
              <TruncatedText
                className="mt-1 truncate text-xs text-text-secondary"
                tooltip={library.description}
              >
                {library.description}
              </TruncatedText>
            )}
          </div>
        </div>
      </TableCell>
      <TableCell className="tabular-nums">{library.documentCount}</TableCell>
      <TableCell className="tabular-nums">
        {library.imageCount ?? '—'}
      </TableCell>
      <TableCell className="whitespace-nowrap text-text-secondary">
        {library.updatedAt || '—'}
      </TableCell>
      <TableCell className="text-right">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleOpen}
          aria-label={w('打开知识库 {{v0}}', { v0: library.name })}
          className="font-medium"
        >
          {w('打开') + ' '}
          <ArrowRight className="size-3.5" />
        </Button>
      </TableCell>
    </TableRow>
  );
}

function LibraryCard({
  library,
  onOpen,
}: {
  library: Library;
  onOpen: (id: string) => void;
}) {
  function handleOpen() {
    onOpen(library.id);
  }
  return (
    <Button
      variant="ghost"
      size="auto"
      aria-label={w('打开知识库 {{v0}}', { v0: library.name })}
      onClick={handleOpen}
      className="group flex min-h-44 w-full min-w-0 flex-col items-stretch justify-start gap-0 whitespace-normal rounded-3xl border border-border-button bg-bg-base p-5 text-left text-text-primary hover:border-border-default hover:bg-bg-card/30 focus-visible:border-accent-primary"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <BookOpen
          className="size-5 shrink-0 text-text-secondary"
          strokeWidth={1.7}
        />
        <span
          className="min-w-0 flex-1 truncate text-base font-semibold"
          title={library.name}
        >
          {library.name}
        </span>
        <ArrowRight className="size-4 shrink-0 text-text-disabled opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      </span>
      <span
        className="mt-3 min-h-10 line-clamp-2 break-words text-sm leading-5 text-text-secondary"
        title={library.description}
      >
        {library.description || w('暂无描述')}
      </span>
      <span className="mt-auto flex min-w-0 items-center justify-between gap-3 border-t border-border-button pt-4 text-xs font-normal text-text-secondary">
        <span className="min-w-0 truncate" title={library.updatedAt}>
          {w('更新于') + ' '}
          {library.updatedAt || '—'}
        </span>
        <span className="shrink-0 tabular-nums">
          {library.documentCount}
          {' ' + w('篇文档') + ' '}
        </span>
      </span>
    </Button>
  );
}

export function Overview({
  team,
  libraries,
  search,
  onSearch,
  onCreate,
  onOpen,
}: {
  team: Team;
  libraries: Library[];
  search: string;
  onSearch: (value: string) => void;
  onCreate: () => void;
  onOpen: (id: string) => void;
}) {
  const [layout, setLayout] = useState<'grid' | 'list'>('grid');
  const editable = canEdit(team);
  const visible = libraries.filter((library) =>
    `${library.name} ${library.description}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );

  function showGrid() {
    setLayout('grid');
  }

  function showList() {
    setLayout('list');
  }

  return (
    <section className="mx-auto w-full max-w-[1320px] space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            {w('知识库')}
          </h1>
          <span className="text-sm text-text-secondary">
            {libraries.length}
            {' ' + w('个') + ' '}
          </span>
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2.5">
          <div className="sm:hidden">
            <SearchInput
              placeholder={w('搜索知识库')}
              value={search}
              onChange={onSearch}
            />
          </div>
          {editable && (
            <Button
              size="lg"
              variant="outline"
              className="bg-bg-base"
              onClick={onCreate}
            >
              <Plus />
              {' ' + w('新建知识库') + ' '}
            </Button>
          )}
          <div
            className="flex shrink-0 items-center rounded-xl border border-border-button bg-bg-card p-0.5"
            aria-label={w('知识库显示方式')}
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={w('列表视图')}
              title={w('列表视图')}
              aria-pressed={layout === 'list'}
              onClick={showList}
              className={cn(
                layout === 'list' && 'bg-bg-base text-text-primary shadow-xs',
              )}
            >
              <List className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={w('卡片视图')}
              title={w('卡片视图')}
              aria-pressed={layout === 'grid'}
              onClick={showGrid}
              className={cn(
                layout === 'grid' && 'bg-bg-base text-text-primary shadow-xs',
              )}
            >
              <LayoutGrid className="size-4" />
            </Button>
          </div>
        </div>
      </div>
      {visible.length ? (
        layout === 'grid' ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((library) => (
              <LibraryCard key={library.id} library={library} onOpen={onOpen} />
            ))}
          </div>
        ) : (
          <Card className="min-w-0 overflow-hidden bg-bg-base shadow-none">
            <Table
              className="min-w-[800px] table-fixed"
              rootClassName="rounded-none"
            >
              <TableHeader>
                <TableRow className="bg-bg-card">
                  <TableHead className="h-10 w-[40%]">
                    {w('知识库名称')}
                  </TableHead>
                  <TableHead className="h-10 w-[12%]">
                    {w('文档数量')}
                  </TableHead>
                  <TableHead className="h-10 w-[12%]">
                    {w('关联图片')}
                  </TableHead>
                  <TableHead className="h-10">{w('更新时间')}</TableHead>
                  <TableHead className="h-10 w-[144px] text-right">
                    {w('操作') + ' '}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((library) => (
                  <LibraryRow
                    key={library.id}
                    library={library}
                    onOpen={onOpen}
                  />
                ))}
              </TableBody>
            </Table>
          </Card>
        )
      ) : (
        <Card className="bg-bg-base shadow-none">
          <EmptyState
            icon={FolderOpen}
            title={search ? w('未找到知识库') : w('还没有知识库')}
            description={
              search
                ? w('试试其他搜索关键词。')
                : editable
                  ? w('新建知识库后即可导入本地文档，形成文档目录。')
                  : w('当前团队还没有可查看的知识库。')
            }
            action={
              !search &&
              editable && (
                <Button
                  variant="accent"
                  className="dark:text-bg-base"
                  onClick={onCreate}
                >
                  <Plus />
                  {' ' + w('新建知识库') + ' '}
                </Button>
              )
            }
          />
        </Card>
      )}
    </section>
  );
}

const WorkspaceDocumentKeys = {
  indexing: (userId: string, library: Library) =>
    ['workspace-indexing', userId, library.teamId, library.id] as const,
  list: (
    userId: string,
    library: Library,
    page: number,
    pageSize: number,
    search: string,
  ) =>
    [
      'knowledge-workspace-documents',
      userId,
      library.teamId,
      library.id,
      page,
      pageSize,
      search,
    ] as const,
};

const StatusLabels: Record<IngestionTaskStatus, string> = {
  [IngestionTaskStatus.UNSTART]: '已上传·待解析',
  [IngestionTaskStatus.CREATED]: '等待解析',
  [IngestionTaskStatus.SCHEDULED]: '等待解析',
  [IngestionTaskStatus.RUNNING]: '解析中',
  [IngestionTaskStatus.STOPPING]: '停止中',
  [IngestionTaskStatus.COMPLETED]: '已导入',
  [IngestionTaskStatus.FAILED]: '解析失败',
  [IngestionTaskStatus.STOPPED]: '已停止',
};

export function DocumentStatus({ document }: { document: IDocumentInfo }) {
  const status = document.ingestion_status || IngestionTaskStatus.UNSTART;
  const complete = status === IngestionTaskStatus.COMPLETED;
  const failed =
    status === IngestionTaskStatus.FAILED ||
    status === IngestionTaskStatus.STOPPED;
  const running = status === IngestionTaskStatus.RUNNING;
  return (
    <div className="min-w-0">
      <Badge
        variant={complete ? 'success' : failed ? 'destructive' : 'secondary'}
        className="gap-1 whitespace-nowrap"
      >
        {complete && <CheckCircle2 className="size-3" />}
        {failed && <CircleX className="size-3" />}
        {running && <LoaderCircle className="size-3 animate-spin" />}
        {document.authored && complete
          ? w('已索引')
          : w(StatusLabels[status] || '未知状态')}
        {running &&
          ` ${Math.round(Math.max(0, Math.min(1, document.progress || 0)) * 100)}%`}
      </Badge>
      {!complete && document.progress_msg && (
        <p
          className={cn(
            'mt-1 line-clamp-2 text-xs break-all',
            failed ? 'text-state-error' : 'text-text-secondary',
          )}
          title={w(document.progress_msg)}
        >
          {w(document.progress_msg)}
        </p>
      )}
    </div>
  );
}

function isImageDocument(document: IDocumentInfo) {
  return /\.(png|jpe?g|gif|bmp|webp|tiff?|svg|ico|heic|avif)$/i.test(
    document.name,
  );
}

function DocumentRow({
  document,
  onPreview,
  onRetry,
}: {
  document: IDocumentInfo;
  onPreview: (doc: IDocumentInfo) => void;
  onRetry?: (id: string) => void;
}) {
  function handlePreview() {
    onPreview(document);
  }
  function handleRetry() {
    onRetry?.(document.id);
  }
  return (
    <TableRow>
      <TableCell className="w-[39%] py-3">
        <FileName name={document.name} />
      </TableCell>
      <TableCell className="whitespace-nowrap text-text-secondary">
        {formatFileSize(document.size)}
      </TableCell>
      <TableCell>
        <DocumentStatus document={document} />
      </TableCell>
      <TableCell className="whitespace-nowrap text-text-secondary">
        {(document.image_count ?? 0) > 0 || isImageDocument(document) ? (
          <span className="inline-flex items-center gap-1.5">
            <Image className="size-4 text-accent-primary" />
            {document.image_count
              ? w('{{v0}} 张图片', { v0: document.image_count })
              : w('图片')}
          </span>
        ) : (
          <span>{document.image_count === 0 ? w('0 张') : '—'}</span>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-text-secondary">
        {document.update_date || document.create_date
          ? dayjs(document.update_date || document.create_date).format(
              'YYYY-MM-DD HH:mm',
            )
          : '—'}
      </TableCell>
      <TableCell className="text-right">
        {onRetry &&
          document.ingestion_status === IngestionTaskStatus.FAILED && (
            <Button variant="ghost" size="sm" onClick={handleRetry}>
              {w('重试')}
            </Button>
          )}
        <Button variant="ghost" size="sm" onClick={handlePreview}>
          {w('详情') + ' '}
          <ChevronRight />
        </Button>
      </TableCell>
    </TableRow>
  );
}

export function DocumentList({
  library,
  team,
  onImport,
  onOpenDocument,
}: {
  library: Library;
  team: Team;
  onImport: () => void;
  onOpenDocument: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const entries = useImportQueue((state) => state.entries);
  const importing = entries.some(
    (entry) =>
      belongsToScope(entry, {
        userId,
        teamId: team.id,
        libraryId: library.id,
      }) && entry.status === ImportStatus.Running,
  );
  const editable = canEdit(library);
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: WorkspaceDocumentKeys.list(
      userId,
      library,
      page,
      pageSize,
      search,
    ),
    gcTime: 0,
    queryFn: () =>
      listWorkspaceDocuments(team.id, library.id, {
        page,
        page_size: pageSize,
        keywords: search || undefined,
      }),
    enabled: !!userId,
    refetchInterval: (query) =>
      importing || query.state.data?.has_active_tasks ? 2500 : false,
  });
  const indexing = useQuery({
    queryKey: WorkspaceDocumentKeys.indexing(userId, library),
    queryFn: () => getWorkspaceIndexingStatus(team.id, library.id),
    enabled: !!userId,
    refetchInterval: 2500,
    gcTime: 0,
  });
  const retryIndex = useMutation({
    mutationFn: (documentId: string) =>
      startWorkspaceIngestion(team.id, library.id, documentId),
    onSuccess: () => {
      void refetch();
      void indexing.refetch();
    },
    onError: (failure) => message.error(documentRequestError(failure)),
  });
  const rebuild = useMutation({
    mutationFn: () => reindexWorkspaceLibrary(team.id, library.id),
    onSuccess: () => {
      message.success(w('已提交重建索引任务'));
      void refetch();
      void indexing.refetch();
    },
    onError: (failure) => message.error(documentRequestError(failure)),
  });
  function rebuildLibrary() {
    rebuild.mutate();
  }
  function retryDocument(id: string) {
    retryIndex.mutate(id);
  }
  const visible = data?.docs ?? [];
  const summary = data?.summary;
  const count = summary?.total ?? library.documentCount;
  const coverage =
    summary && summary.total > 0
      ? `${((summary.indexed / summary.total) * 100).toFixed(1)}%`
      : '—';
  function handleSearch(value: string) {
    setSearch(value);
    setPage(1);
  }
  function updatePagination(nextPage: number, nextSize: number) {
    setPage(nextPage);
    setPageSize(nextSize);
  }
  function handleOpenDocument(document: IDocumentInfo) {
    onOpenDocument(document.id);
  }
  function refreshDocuments() {
    void refetch();
  }

  return (
    <>
      <PageHeading
        title={library.name}
        description={library.description || w('查看与管理此知识库中的文档。')}
      />
      <Card className="grid grid-cols-2 divide-border-button bg-bg-base shadow-none lg:grid-cols-4 lg:divide-x">
        <div className="min-w-0 px-5 py-4">
          <div className="text-xs font-medium text-text-secondary">
            {w('文档总数') + ' '}
          </div>
          <div className="mt-2 text-xl font-semibold tabular-nums">{count}</div>
        </div>
        <div className="min-w-0 px-5 py-4">
          <div className="text-xs font-medium text-text-secondary">
            {w('可召回文档') + ' '}
          </div>
          <div className="mt-2 text-xl font-semibold tabular-nums">
            {summary?.indexed ?? '—'}
          </div>
        </div>
        <div className="min-w-0 px-5 py-4">
          <div className="text-xs font-medium text-text-secondary">
            {w('向量化覆盖率') + ' '}
          </div>
          <div className="mt-2 text-xl font-semibold tabular-nums text-accent-primary">
            {coverage}
          </div>
        </div>
        <div className="min-w-0 px-5 py-4">
          <div className="text-xs font-medium text-text-secondary">
            {w('关联图片') + ' '}
          </div>
          <div className="mt-2 text-xl font-semibold tabular-nums">
            {summary?.images ?? library.imageCount ?? '—'}
          </div>
        </div>
      </Card>
      <Card className="flex flex-wrap items-center justify-between gap-3 bg-bg-base px-5 py-3 shadow-none">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="font-medium">{w('向量化队列')}</span>
          <span className="text-text-secondary">
            {w('等待')} <strong>{indexing.data?.queued ?? '—'}</strong>
          </span>
          <span className="text-text-secondary">
            {w('运行中')} <strong>{indexing.data?.running ?? '—'}</strong>
          </span>
          <span className="text-text-secondary">
            {w('等待重试')} <strong>{indexing.data?.retrying ?? '—'}</strong>
          </span>
          <span className="text-text-secondary">
            {w('失败')} <strong>{indexing.data?.failed ?? '—'}</strong>
          </span>
        </div>
        {editable && (
          <Button
            variant="outline"
            size="sm"
            onClick={rebuildLibrary}
            loading={rebuild.isPending}
            disabled={rebuild.isPending}
          >
            {w('重建索引')}
          </Button>
        )}
      </Card>
      <Card className="min-w-0 overflow-hidden bg-bg-base shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold">{w('文档列表')}</h2>
            <Badge variant="secondary">{count}</Badge>
          </div>
          <SearchInput
            placeholder={w('搜索文档名称')}
            value={search}
            onChange={handleSearch}
          />
        </div>
        {isError ? (
          <div className="p-5 pt-0 [overflow-wrap:anywhere]">
            <EmptyState
              icon={CircleX}
              title={w('无法加载文档')}
              description={documentRequestError(error)}
              action={<Button onClick={refreshDocuments}>{w('重试')}</Button>}
            />
          </div>
        ) : isLoading ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-text-secondary">
            <LoaderCircle className="size-4 animate-spin" />
            {w('正在读取文档…') + ' '}
          </div>
        ) : visible.length ? (
          <Table
            className="min-w-[760px] table-fixed"
            rootClassName="rounded-none"
          >
            <TableHeader>
              <TableRow className="bg-bg-card">
                <TableHead className="h-10 w-[36%]">{w('文档名称')}</TableHead>
                <TableHead className="h-10 w-[12%]">{w('大小')}</TableHead>
                <TableHead className="h-10 w-[16%]">{w('导入状态')}</TableHead>
                <TableHead className="h-10 w-[10%]">{w('图片')}</TableHead>
                <TableHead className="h-10 w-[17%]">{w('更新时间')}</TableHead>
                <TableHead className="h-10 text-right">{w('操作')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((document) => (
                <DocumentRow
                  key={document.id}
                  document={document}
                  onPreview={handleOpenDocument}
                  onRetry={
                    editable && !retryIndex.isPending
                      ? retryDocument
                      : undefined
                  }
                />
              ))}
            </TableBody>
          </Table>
        ) : (
          <div className="p-5 pt-0">
            <EmptyState
              icon={FileText}
              title={search ? w('未找到文档') : w('暂无文档')}
              description={
                search
                  ? w('请尝试其他关键词。')
                  : editable
                    ? w('从本地选择文件或文件夹开始导入。')
                    : w('当前文档库还没有可查看的文档。')
              }
              action={
                !search &&
                editable && (
                  <Button
                    variant="accent"
                    className="dark:text-bg-base"
                    onClick={onImport}
                  >
                    {w('批量导入') + ' '}
                  </Button>
                )
              }
            />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-button px-5 py-3 text-xs text-text-secondary">
          <span>
            {w('显示') + ' '}
            {visible.length} / {data?.total ?? 0}
            {' ' + w('份文档') + ' '}
          </span>
          {data && data.total > pageSize && (
            <RAGFlowPagination
              current={page}
              pageSize={pageSize}
              total={data.total}
              onChange={updatePagination}
              showSizeChanger={false}
            />
          )}
        </div>
      </Card>
    </>
  );
}
