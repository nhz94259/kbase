import { SelectWithSearch } from '@/components/originui/select-with-search';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import message from '@/components/ui/message';
import { Progress } from '@/components/ui/progress';
import { RAGFlowPagination } from '@/components/ui/ragflow-pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  IndexTaskState,
  type WorkspaceIndexTask,
} from '@/interfaces/database/knowledge-workspace-index-task';
import { cn } from '@/lib/utils';
import { w } from '@/locales/workspace-language';
import {
  documentRequestError,
  listWorkspaceIndexTasks,
  startWorkspaceIngestion,
} from '@/services/knowledge-workspace-document-service';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { CircleX, ListTodo, LoaderCircle, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, PageHeading, SearchInput } from '../shared/components';
import {
  canEdit,
  type Library,
  type Team,
  useWorkspace,
} from '../shared/model';

const PageSize = 30;
const All = 'all';
const StateLabels: Record<IndexTaskState, string> = {
  [IndexTaskState.Pending]: '待索引',
  [IndexTaskState.Queued]: '排队中',
  [IndexTaskState.Parsing]: '解析中',
  [IndexTaskState.Embedding]: '向量化中',
  [IndexTaskState.Retrying]: '等待重试',
  [IndexTaskState.Published]: '已发布',
  [IndexTaskState.Failed]: '失败',
  [IndexTaskState.Stopping]: '停止中',
  [IndexTaskState.Stopped]: '已停止',
};
const SummaryStates = [
  IndexTaskState.Pending,
  IndexTaskState.Queued,
  IndexTaskState.Parsing,
  IndexTaskState.Embedding,
  IndexTaskState.Retrying,
  IndexTaskState.Failed,
  IndexTaskState.Published,
];
const IndexTaskKeys = {
  page: (
    user: string,
    team: string,
    library: string,
    state: string,
    search: string,
    page: number,
  ) =>
    [
      'workspace-index-tasks',
      user,
      team,
      library,
      state,
      search,
      page,
    ] as const,
};

function TaskRow({
  task,
  editable,
  retrying,
  onRetry,
  onOpen,
}: {
  task: WorkspaceIndexTask;
  editable: boolean;
  retrying: boolean;
  onRetry(task: WorkspaceIndexTask): void;
  onOpen(libraryId: string, documentId: string): void;
}) {
  const running =
    task.state === IndexTaskState.Parsing ||
    task.state === IndexTaskState.Embedding;
  const published = task.state === IndexTaskState.Published;
  const failed = task.state === IndexTaskState.Failed;
  const progress = Math.round(task.progress * 100);
  const operator =
    task.content_update_source === 'source_sync'
      ? w('系统同步')
      : task.operator_name ||
        (task.content_update_source === 'user' ? w('已删除成员') : w('未记录'));
  function handleOpen() {
    onOpen(task.library_id, task.id);
  }
  function handleRetry() {
    onRetry(task);
  }
  return (
    <TableRow>
      <TableCell className="min-w-0 py-3">
        <TruncatedText
          className="block truncate font-medium"
          tooltip={task.name}
        >
          {task.name}
        </TruncatedText>
        <TruncatedText
          className="mt-1 block truncate text-xs text-text-secondary"
          tooltip={[task.library_name, task.parent_path]
            .filter(Boolean)
            .join(' / ')}
        >
          {[task.library_name, task.parent_path].filter(Boolean).join(' / ')}
        </TruncatedText>
      </TableCell>
      <TableCell className="min-w-0">
        <TruncatedText className="block truncate text-sm" tooltip={operator}>
          {operator}
        </TruncatedText>
      </TableCell>
      <TableCell className="min-w-0 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              published ? 'success' : failed ? 'destructive' : 'secondary'
            }
            className="whitespace-nowrap"
          >
            {running && <LoaderCircle className="size-3 animate-spin" />}
            {w(StateLabels[task.state])}
          </Badge>
          {running && (
            <span className="text-xs tabular-nums text-text-secondary">
              {progress}%
            </span>
          )}
        </div>
        {running && <Progress className="mt-2 h-1.5" value={progress} />}
        {!published && task.progress_msg && (
          <TruncatedText
            className="mt-1 block truncate text-xs text-text-secondary"
            tooltip={w(task.progress_msg)}
          >
            {w(task.progress_msg)}
          </TruncatedText>
        )}
        {task.state === IndexTaskState.Retrying && task.retry_at > 0 && (
          <p className="mt-1 text-xs text-text-secondary">
            {w('下次重试')} {dayjs.unix(task.retry_at).format('HH:mm:ss')}
          </p>
        )}
        {task.retry_count > 0 && (
          <p className="mt-1 text-xs text-text-secondary">
            {w('已重试 {{v0}} 次', { v0: task.retry_count })}
          </p>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs tabular-nums">
        <div>
          {w('当前版本')} {task.revision}
        </div>
        <div className="mt-1 text-text-secondary">
          {task.published_revision === null
            ? w('尚未发布')
            : `${w('已发布版本')} ${task.published_revision}`}
        </div>
        {task.published_revision !== null &&
          task.published_revision !== task.revision && (
            <div className="mt-1 text-text-secondary">{w('旧版本可召回')}</div>
          )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs tabular-nums text-text-secondary">
        {task.content_updated_at
          ? dayjs(task.content_updated_at).format('YYYY-MM-DD HH:mm:ss')
          : w('未记录')}
      </TableCell>
      <TableCell className="whitespace-nowrap text-right">
        {failed && editable && (
          <Button
            variant="ghost"
            size="sm"
            className="px-2"
            disabled={retrying}
            onClick={handleRetry}
          >
            {w('重试')}
          </Button>
        )}
        <Button variant="ghost" size="sm" className="px-2" onClick={handleOpen}>
          {w('详情')}
        </Button>
      </TableCell>
    </TableRow>
  );
}

export function IndexTasksPage({
  team,
  libraries,
  onOpenDocument,
}: {
  team: Team;
  libraries: Library[];
  onOpenDocument(libraryId: string, documentId: string): void;
}) {
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const [libraryId, setLibraryId] = useState(All);
  const [state, setState] = useState(All);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const scope = libraries.some((library) => library.id === libraryId)
    ? libraryId
    : All;
  const query = useQuery({
    queryKey: IndexTaskKeys.page(userId, team.id, scope, state, search, page),
    queryFn: () =>
      listWorkspaceIndexTasks(team.id, {
        page,
        page_size: PageSize,
        library_id: scope === All ? undefined : scope,
        state: state === All ? undefined : (state as IndexTaskState),
        keywords: search.trim() || undefined,
      }),
    enabled: !!userId,
    retry: false,
    refetchInterval: 1000,
  });
  const retry = useMutation({
    mutationFn: (task: WorkspaceIndexTask) =>
      startWorkspaceIngestion(team.id, task.library_id, task.id),
    onSuccess: () => {
      message.success(w('已提交重试任务'));
      void query.refetch();
    },
    onError: (error) => message.error(documentRequestError(error)),
  });
  function changeLibrary(id: string) {
    setLibraryId(id);
    setPage(1);
  }
  function changeState(value: string) {
    setState(value);
    setPage(1);
  }
  function changeSearch(value: string) {
    setSearch(value);
    setPage(1);
  }
  function handleRefresh() {
    void query.refetch();
  }
  function handleRetry(task: WorkspaceIndexTask) {
    retry.mutate(task);
  }
  const summary = query.data?.summary;
  const tasks = query.data?.tasks ?? [];
  const cards = [
    { key: All, label: '全部文档', count: summary?.total },
    ...SummaryStates.map((key) => ({
      key,
      label: StateLabels[key],
      count: summary?.counts[key],
    })),
  ];
  return (
    <div className="min-w-0 space-y-5">
      <PageHeading
        title={w('索引任务')}
        description={w('查看当前团队文档的索引更新、向量化进度和发布状态。')}
        action={
          <Button
            variant="outline"
            onClick={handleRefresh}
            loading={query.isLoading}
          >
            <RefreshCw className="size-4" />
            {w('刷新')}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[180px] flex-1 space-y-1 sm:max-w-72">
          <label
            htmlFor="index-task-library"
            className="text-xs font-medium text-text-secondary"
          >
            {w('知识库')}
          </label>
          <SelectWithSearch
            triggerId="index-task-library"
            triggerClassName="w-full"
            value={scope}
            onChange={changeLibrary}
            options={[
              { label: w('全部知识库'), value: All },
              ...libraries.map((library) => ({
                label: library.name,
                value: library.id,
              })),
            ]}
          />
        </div>
        <div className="min-w-[160px] space-y-1">
          <label
            htmlFor="index-task-state"
            className="text-xs font-medium text-text-secondary"
          >
            {w('任务状态')}
          </label>
          <SelectWithSearch
            triggerId="index-task-state"
            triggerClassName="w-full"
            value={state}
            onChange={changeState}
            options={[
              { label: w('全部状态'), value: All },
              ...Object.entries(StateLabels).map(([value, label]) => ({
                label: w(label),
                value,
              })),
            ]}
          />
        </div>
        <div className="ml-auto min-w-0">
          <SearchInput
            placeholder={w('搜索文档')}
            value={search}
            onChange={changeSearch}
          />
        </div>
      </div>
      <Card className="grid grid-cols-2 gap-px overflow-hidden bg-border-button shadow-none sm:grid-cols-4 xl:grid-cols-8">
        {cards.map((card) => (
          <button
            key={card.key}
            type="button"
            aria-pressed={state === card.key}
            onClick={() => changeState(card.key)}
            className={cn(
              'min-w-0 bg-bg-base px-4 py-3 text-left hover:bg-bg-card',
              state === card.key && 'bg-accent-primary/5 text-accent-primary',
            )}
          >
            <div className="text-xs font-medium text-text-secondary">
              {w(card.label)}
            </div>
            <div className="mt-1.5 text-xl font-semibold tabular-nums">
              {card.count ?? '—'}
            </div>
          </button>
        ))}
      </Card>
      <Card className="min-w-0 overflow-hidden bg-bg-base shadow-none">
        {query.isError ? (
          <EmptyState
            icon={CircleX}
            title={w('无法加载索引任务')}
            description={documentRequestError(query.error)}
            action={<Button onClick={handleRefresh}>{w('重试')}</Button>}
          />
        ) : query.isLoading ? (
          <div className="flex items-center justify-center gap-2 p-12 text-sm text-text-secondary">
            <LoaderCircle className="size-4 animate-spin" />
            {w('加载中')}
          </div>
        ) : tasks.length ? (
          <Table
            className="min-w-[900px] table-fixed"
            rootClassName="rounded-none"
          >
            <TableHeader>
              <TableRow className="bg-bg-card">
                <TableHead className="w-[25%]">{w('文档名称')}</TableHead>
                <TableHead className="w-[11%]">{w('操作人')}</TableHead>
                <TableHead className="w-[22%]">{w('任务状态')}</TableHead>
                <TableHead className="w-[16%]">{w('索引版本')}</TableHead>
                <TableHead className="w-[15%]">{w('文档更新时间')}</TableHead>
                <TableHead className="w-[11%] whitespace-nowrap text-right">
                  {w('操作')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => {
                const library = libraries.find(
                  (item) => item.id === task.library_id,
                );
                return (
                  <TaskRow
                    key={task.id}
                    task={task}
                    editable={!!library && canEdit(library)}
                    retrying={retry.isPending}
                    onRetry={handleRetry}
                    onOpen={onOpenDocument}
                  />
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <EmptyState
            icon={ListTodo}
            title={w('暂无符合条件的索引任务')}
            description={w('导入或更新文档后可在此查看索引进度。')}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-button px-4 py-3 text-xs text-text-secondary">
          <span>{w('共 {{v0}} 项', { v0: query.data?.total ?? 0 })}</span>
          {!!query.data && query.data.total > PageSize && (
            <RAGFlowPagination
              current={page}
              pageSize={PageSize}
              total={query.data.total}
              showSizeChanger={false}
              onChange={setPage}
            />
          )}
        </div>
      </Card>
    </div>
  );
}
