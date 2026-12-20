import { w } from '@/locales/workspace-language';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import type {
  WorkspaceEvaluationRecord,
  WorkspaceEvaluationResult,
} from '@/interfaces/database/knowledge-workspace-evaluation';
import { workspaceEvaluationService } from '@/services/knowledge-workspace-evaluation-service';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  BookOpen,
  ChevronRight,
  Clock3,
  FileText,
  Image,
  Search,
  Save,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { EmptyState, PageHeading } from '../shared/components';
import { errorMessage, Library, Team, useWorkspace } from '../shared/model';

const EvaluationKeys = {
  history: (userId: string, teamId: string) =>
    ['knowledge-workspace-evaluation', userId, teamId] as const,
};

function ScopeOption({
  library,
  checked,
  onChange,
  disabled,
}: {
  library: Library;
  checked: boolean;
  disabled: boolean;
  onChange: (id: string, checked: boolean) => void;
}) {
  function handleChange(value: boolean | 'indeterminate') {
    onChange(library.id, value === true);
  }
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-2.5 px-3 py-2.5 hover:bg-bg-card">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onCheckedChange={handleChange}
        aria-label={library.name}
      />
      <BookOpen className="size-4 shrink-0 text-text-secondary" />
      <TruncatedText
        className="min-w-0 flex-1 truncate text-sm"
        tooltip={library.name}
      >
        {library.name}
      </TruncatedText>
      <span className="shrink-0 text-xs text-text-secondary">
        {library.documentCount}
        {' ' + w('份') + ' '}
      </span>
    </label>
  );
}

function ResultRow({
  result,
  rank,
}: {
  result: WorkspaceEvaluationResult;
  rank: number;
}) {
  const imageReferences = result.image_refs ?? [];
  const imageLocations = imageReferences.map((ref) =>
    [
      ref.page ? w('第 {{v0}} 页', { v0: ref.page }) : '',
      ref.row_index !== undefined
        ? w('行索引 {{v0}}', { v0: ref.row_index })
        : '',
      ref.column_index !== undefined
        ? w('列索引 {{v0}}', { v0: ref.column_index })
        : '',
      w('文本偏移 {{v0}}', { v0: ref.text_offset }),
    ]
      .filter(Boolean)
      .join(' · '),
  );

  return (
    <article className="px-5 py-4">
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-accent-primary/10 text-sm font-semibold tabular-nums text-accent-primary">
          {String(rank).padStart(2, '0')}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="size-4 shrink-0 text-text-secondary" />
            <TruncatedText
              className="min-w-0 truncate font-semibold"
              tooltip={result.document_name}
            >
              {result.document_name}
            </TruncatedText>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <span className="inline-flex min-w-0 max-w-full items-center gap-1">
              <BookOpen className="size-3.5 shrink-0" />
              <TruncatedText className="truncate" tooltip={result.library_name}>
                {result.library_name}
              </TruncatedText>
            </span>
            {!!result.page && (
              <span>
                {w('· 第') + ' '}
                {result.page}
                {' ' + w('页')}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-xs text-text-secondary">{w('相关分数')}</div>
          <div className="mt-0.5 text-base font-semibold tabular-nums text-accent-primary">
            {result.score.toFixed(3)}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-3 sm:pl-11">
        <div className="min-w-[180px] flex-1 rounded-xl bg-bg-card/60 px-3.5 py-3 text-sm leading-6 break-words">
          {result.snippet}
        </div>
        {result.image && (
          <div className="flex w-36 shrink-0 flex-col items-center justify-center rounded-xl border border-dashed border-border-default bg-bg-card/30 px-2 py-2 text-center text-xs text-text-secondary">
            <Image className="mb-1.5 size-6 text-accent-primary" />
            <span className="line-clamp-2 break-words" title={result.image}>
              {result.image}
            </span>
            <span
              className="mt-1 line-clamp-2 break-words text-text-disabled"
              title={imageLocations.join('\n')}
            >
              {imageReferences.length > 1 &&
                w('{{v0}} 张 ·', { v0: imageReferences.length }) + ' '}
              {imageLocations[0] ?? w('关联图片位置')}
            </span>
          </div>
        )}
      </div>
    </article>
  );
}

function HistoryRow({
  record,
  onOpen,
  active,
  disabled,
}: {
  record: WorkspaceEvaluationRecord;
  onOpen: (record: WorkspaceEvaluationRecord) => void;
  active: boolean;
  disabled: boolean;
}) {
  function handleOpen() {
    onOpen(record);
  }
  return (
    <Button
      variant="ghost"
      className={`h-auto w-full min-w-0 justify-start rounded-xl p-3 text-left ${active ? 'bg-bg-card' : ''}`}
      onClick={handleOpen}
      disabled={disabled}
    >
      <Clock3 className="size-4 text-text-secondary" />
      <div className="min-w-0 flex-1">
        <TruncatedText
          className="truncate font-medium text-text-primary"
          tooltip={record.query}
        >
          {record.query}
        </TruncatedText>
        <p className="mt-1 truncate text-xs font-normal text-text-secondary">
          {dayjs(record.created_at).format('YYYY-MM-DD HH:mm')} ·{' '}
          {record.results.length}
          {' ' + w('条') + ' '}
        </p>
      </div>
      <ChevronRight className="text-text-secondary" />
    </Button>
  );
}

export function EvaluationPage({
  teams,
  libraries,
  activeTeamId,
  initialLibraryId,
}: {
  teams: Team[];
  libraries: Library[];
  activeTeamId: string;
  initialLibraryId?: string;
}) {
  const [teamOverride, setTeamOverride] = useState<string>();
  const teamId = teamOverride ?? activeTeamId;
  const [selection, setSelection] = useState<Set<string> | undefined>(() =>
    initialLibraryId ? new Set([initialLibraryId]) : undefined,
  );
  const [query, setQuery] = useState('');
  const [evaluation, setEvaluation] = useState<WorkspaceEvaluationRecord>();
  const [actionError, setActionError] = useState('');
  const [openingHistory, setOpeningHistory] = useState(false);
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const queryClient = useQueryClient();
  const available = libraries.filter((library) => library.teamId === teamId);
  const selected = available.filter(
    (library) => !selection || selection.has(library.id),
  );
  const history = useQuery({
    queryKey: EvaluationKeys.history(userId, teamId),
    queryFn: () => workspaceEvaluationService.list(teamId),
    enabled: !!userId && !!teamId,
    retry: false,
    gcTime: 0,
  });
  const records = history.data ?? [];
  const runMutation = useMutation({
    mutationFn: () =>
      workspaceEvaluationService.run(teamId, {
        dataset_ids: selected.map((library) => library.id),
        query: query.trim(),
      }),
  });
  const saveMutation = useMutation({
    mutationFn: (record: WorkspaceEvaluationRecord) =>
      workspaceEvaluationService.save(record.team_id, record.id),
  });
  const busy =
    runMutation.isPending || saveMutation.isPending || openingHistory;
  const saved = evaluation?.saved ?? false;

  function handleTeam(value: string) {
    setTeamOverride(value);
    setSelection(undefined);
    setEvaluation(undefined);
    setActionError('');
  }
  function handleSelection(id: string, checked: boolean) {
    setSelection((previous) => {
      const next = new Set(previous ?? available.map((library) => library.id));
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  function handleAll() {
    setSelection(selected.length === available.length ? new Set() : undefined);
  }
  function handleQuery(event: React.ChangeEvent<HTMLTextAreaElement>) {
    setQuery(event.target.value);
  }
  function handleSample() {
    setQuery(w('设备安装与接线需要注意哪些事项？'));
  }
  async function handleEvaluate() {
    if (!query.trim() || !selected.length) return;
    setActionError('');
    setEvaluation(undefined);
    try {
      setEvaluation(await runMutation.mutateAsync());
    } catch (error) {
      setActionError(w('评测失败：{{v0}}', { v0: errorMessage(error) }));
    }
  }
  async function handleSave() {
    if (!evaluation || saved) return;
    setActionError('');
    try {
      const record = await saveMutation.mutateAsync(evaluation);
      setEvaluation(record);
      await queryClient.invalidateQueries({
        queryKey: EvaluationKeys.history(userId, record.team_id),
      });
    } catch (error) {
      setActionError(w('保存失败：{{v0}}', { v0: errorMessage(error) }));
    }
  }
  async function handleHistoryOpen(record: WorkspaceEvaluationRecord) {
    setActionError('');
    setEvaluation(undefined);
    setOpeningHistory(true);
    try {
      const response = await history.refetch();
      const current = response.isSuccess
        ? response.data.find((item) => item.id === record.id)
        : undefined;
      if (!current) throw new Error(w('记录已不可访问或不存在。'));
      setEvaluation(current);
    } catch (error) {
      setActionError(w('打开记录失败：{{v0}}', { v0: errorMessage(error) }));
    } finally {
      setOpeningHistory(false);
    }
  }
  function handleRetryHistory() {
    void history.refetch();
  }
  return (
    <>
      <PageHeading
        title={w('在线评测')}
        description={w(
          '在选定的团队与文档库范围内发起查询，查看召回结果及命中内容。',
        )}
      />
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Card className="bg-bg-base p-5 shadow-none">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Search className="size-4 text-accent-primary" />
              {w('评测配置') + ' '}
            </h2>
            <div className="mt-5 space-y-4">
              <div className="space-y-2 text-sm">
                <label htmlFor="evaluation-team" className="font-medium">
                  {w('评测团队') + ' '}
                </label>
                <SelectWithSearch
                  triggerId="evaluation-team"
                  triggerClassName="w-full"
                  options={teams.map((team) => ({
                    label: team.name,
                    value: team.id,
                  }))}
                  value={teamId}
                  disabled={busy}
                  onChange={handleTeam}
                />
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    {w('文档库范围')}{' '}
                    <span className="text-xs font-normal text-text-secondary">
                      ({selected.length})
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={handleAll}
                    disabled={!available.length || busy}
                  >
                    {selected.length === available.length
                      ? w('取消全选')
                      : w('全选')}
                  </Button>
                </div>
                <div className="overflow-hidden rounded-xl border border-border-button divide-y divide-border-button">
                  {available.map((library) => (
                    <ScopeOption
                      key={library.id}
                      library={library}
                      checked={!selection || selection.has(library.id)}
                      disabled={busy}
                      onChange={handleSelection}
                    />
                  ))}
                  {!available.length && (
                    <p className="px-3 py-3 text-xs text-text-secondary">
                      {w('当前团队暂无文档库。') + ' '}
                    </p>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="evaluation-query"
                    className="text-sm font-medium"
                  >
                    {w('查询内容') + ' '}
                  </label>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={handleSample}
                  >
                    {w('填入示例') + ' '}
                  </Button>
                </div>
                <Textarea
                  id="evaluation-query"
                  value={query}
                  disabled={busy}
                  onChange={handleQuery}
                  placeholder={w('输入您想检索的问题...')}
                  rows={4}
                  maxLength={500}
                  resize="vertical"
                />
                <span className="block text-right text-xs text-text-secondary">
                  {query.length}/500
                </span>
              </div>
              <Button
                size="lg"
                variant="accent"
                className="w-full dark:text-bg-base"
                onClick={handleEvaluate}
                loading={runMutation.isPending}
                disabled={!query.trim() || !selected.length || busy}
              >
                <Sparkles />
                {w('开始评测') + ' '}
              </Button>
              <p className="text-xs leading-5 text-text-secondary">
                {w('混合召回与重排后展示前 5 条相关结果。') + ' '}
              </p>
            </div>
          </Card>
          <Card className="bg-bg-base p-4 shadow-none">
            <div className="flex items-center gap-2 pb-3">
              <Clock3 className="size-4 text-text-secondary" />
              <h2 className="font-semibold">{w('评测记录')}</h2>
              <Badge variant="secondary">{records.length}</Badge>
            </div>
            {history.isPending ? (
              <p className="rounded-xl bg-bg-card p-3 text-xs text-text-secondary">
                {w('正在加载评测记录…') + ' '}
              </p>
            ) : history.isError ? (
              <div className="space-y-2 rounded-xl bg-bg-card p-3 text-xs">
                <p className="break-words text-text-secondary">
                  {w('加载评测记录失败：')}
                  {errorMessage(history.error)}
                </p>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={handleRetryHistory}
                >
                  {w('重试') + ' '}
                </Button>
              </div>
            ) : records.length ? (
              <div className="max-h-56 space-y-1 overflow-y-auto">
                {records.map((record) => (
                  <HistoryRow
                    record={record}
                    key={record.id}
                    onOpen={handleHistoryOpen}
                    disabled={busy}
                    active={evaluation?.id === record.id}
                  />
                ))}
              </div>
            ) : (
              <p className="rounded-xl bg-bg-card p-3 text-xs leading-5 text-text-secondary">
                {w('暂无记录。评测完成后点击「保存记录」即可回看。') + ' '}
              </p>
            )}
          </Card>
        </div>
        <Card className="min-w-0 overflow-hidden bg-bg-base shadow-none">
          <div className="border-b border-border-button px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-base font-semibold">
                  {w('召回结果')}{' '}
                  <span className="ml-1 text-sm font-normal text-text-secondary">
                    {evaluation
                      ? w('{{v0}} 条', { v0: evaluation.results.length })
                      : ''}
                  </span>
                </h2>
              </div>
              <Button
                variant="outline"
                loading={saveMutation.isPending}
                disabled={!evaluation || saved || busy}
                onClick={handleSave}
              >
                <Save />
                {saved ? w('已保存') : w('保存记录')}
              </Button>
            </div>
            {evaluation && (
              <div className="mt-4 rounded-xl bg-bg-card/60 p-3.5">
                <p className="break-words text-sm">
                  <span className="text-text-secondary">
                    {w('查询 ·') + ' '}
                  </span>
                  {evaluation.query}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="max-w-full">
                    <TruncatedText
                      className="truncate"
                      tooltip={evaluation.team_name}
                    >
                      {evaluation.team_name}
                    </TruncatedText>
                  </Badge>
                  {evaluation.libraries.map((library) => (
                    <Badge
                      variant="outline"
                      key={library.id}
                      className="min-w-0 max-w-full"
                    >
                      <TruncatedText
                        className="truncate"
                        tooltip={library.name}
                      >
                        {library.name}
                      </TruncatedText>
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
          {actionError && (
            <div
              role="alert"
              className="mx-5 mt-4 rounded-xl border border-state-error/40 bg-state-error/10 px-4 py-3 text-sm break-words text-state-error"
            >
              {actionError}
            </div>
          )}
          {evaluation?.results.length ? (
            <div className="divide-y divide-border-button">
              {evaluation.results.map((result, index) => (
                <ResultRow key={result.id} result={result} rank={index + 1} />
              ))}
            </div>
          ) : (
            <div className="flex min-h-[320px] items-center justify-center">
              <EmptyState
                icon={Search}
                title={
                  runMutation.isPending
                    ? w('正在召回与排序')
                    : evaluation
                      ? w('未召回匹配片段')
                      : w('等待开始评测')
                }
                description={
                  evaluation
                    ? w('请更换查询关键词或调整文档库范围。')
                    : w('在左侧选择检索范围、填写查询并开始评测。')
                }
              />
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
