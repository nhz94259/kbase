import { SelectWithSearch } from '@/components/originui/select-with-search';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import message from '@/components/ui/message';
import { cn } from '@/lib/utils';
import { w } from '@/locales/workspace-language';
import {
  documentRequestError,
  downloadDocumentRevision,
  labelDocumentRevision,
  listDocumentHistory,
  readDocumentRevision,
  restoreDocumentRevision,
  type WorkspaceDocumentRevision,
  type WorkspaceDocumentRevisionDetail,
} from '@/services/knowledge-workspace-document-service';
import { downloadFileFromBlob } from '@/utils/file-util';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { diffLines } from 'diff';
import {
  ArrowLeft,
  CircleX,
  Download,
  FileText,
  History,
  LoaderCircle,
  RotateCcw,
  Tag,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { EmptyState } from '../shared/components';
import { canEdit, type Library, useWorkspace } from '../shared/model';
import { MarkdownBody } from './markdown-document';
import {
  DocumentFilePreview,
  supportsOriginalPreview,
} from './document-file-preview';

enum HistoryFilter {
  All = 'all',
  Named = 'named',
}

function revisionDate(record: WorkspaceDocumentRevision) {
  return record.updated_at
    ? dayjs(record.updated_at).format('YYYY-MM-DD HH:mm:ss')
    : w('时间未记录');
}

function revisionTitle(record: WorkspaceDocumentRevision) {
  return record.label || w('版本 {{v0}}', { v0: record.revision });
}

function RecordRow({
  record,
  current,
  active,
  onSelect,
}: {
  record: WorkspaceDocumentRevision;
  current: boolean;
  active: boolean;
  onSelect(revision: number): void;
}) {
  function select() {
    onSelect(record.revision);
  }
  return (
    <Button
      variant="ghost"
      size="auto"
      aria-pressed={active}
      onClick={select}
      className={cn(
        'h-auto w-full justify-start rounded-none border-l-2 border-transparent px-4 py-3.5 text-left whitespace-normal hover:bg-bg-card',
        active && 'border-l-accent-primary bg-accent-primary/8',
      )}
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <TruncatedText
            className="truncate text-sm font-medium text-text-primary"
            tooltip={revisionTitle(record)}
          >
            {revisionTitle(record)}
          </TruncatedText>
          {current && (
            <Badge variant="outline" className="shrink-0 text-accent-primary">
              {w('当前版本')}
            </Badge>
          )}
          {!current && record.published && (
            <Badge variant="secondary" className="shrink-0">
              {w('已发布')}
            </Badge>
          )}
        </div>
        <div className="text-xs tabular-nums text-text-secondary">
          {revisionDate(record)}
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-text-secondary">
          <TruncatedText
            className="truncate"
            tooltip={record.operator_name || ''}
          >
            {record.update_source === 'source_sync'
              ? w('系统同步')
              : record.operator_name || w('未记录')}
          </TruncatedText>
          {current && record.published && <span>{w('已发布')}</span>}
        </div>
      </div>
    </Button>
  );
}

function HistoryPreview({
  record,
  library,
  documentId,
  userId,
  onDownload,
}: {
  record: WorkspaceDocumentRevisionDetail;
  library: Library;
  documentId: string;
  userId: string;
  onDownload(record: WorkspaceDocumentRevision): void;
}) {
  const suffix = record.name.split('.').pop()?.toLowerCase() ?? '';
  const markdown = ['md', 'markdown'].includes(suffix);
  function download() {
    onDownload(record);
  }
  if (record.content !== undefined && !record.content.trim()) {
    return <EmptyState icon={FileText} title={w('空白文档')} description="" />;
  }
  if (record.content !== undefined && markdown) {
    return <MarkdownBody content={record.content} />;
  }
  if (supportsOriginalPreview({ size: record.size, suffix })) {
    return (
      <DocumentFilePreview
        library={library}
        userId={userId}
        document={{
          id: documentId,
          name: record.name,
          suffix,
          update_date: record.updated_at ?? '',
        }}
        revision={record.revision}
      />
    );
  }
  if (record.content !== undefined) {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-sm leading-7">
        {record.content}
      </pre>
    );
  }
  return (
    <EmptyState
      icon={FileText}
      title={record.name}
      description={w('下载该版本原文件查看完整内容。')}
      action={
        <Button variant="outline" onClick={download}>
          <Download />
          {w('下载原文件')}
        </Button>
      }
    />
  );
}

function LoadingHistory() {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-text-secondary">
      <LoaderCircle className="size-4 animate-spin" />
      {w('加载中')}
    </div>
  );
}

function RevisionComparison({
  previous,
  current,
}: {
  previous: WorkspaceDocumentRevisionDetail;
  current: WorkspaceDocumentRevisionDetail;
}) {
  const changes = useMemo(() => {
    if (previous.content === undefined || current.content === undefined)
      return undefined;
    return diffLines(previous.content, current.content, { timeout: 500 });
  }, [previous.content, current.content]);
  const hasChanges =
    changes?.some((item) => item.added || item.removed) ||
    previous.name !== current.name;
  if (previous.content === undefined || current.content === undefined) {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        {[previous, current].map((record) => (
          <div
            key={record.revision}
            className="space-y-2 rounded-lg border border-border-button p-4"
          >
            <div className="font-medium">{revisionTitle(record)}</div>
            <p className="break-words text-sm">{record.name}</p>
            <p className="text-xs text-text-secondary">
              {record.size.toLocaleString()} B · {revisionDate(record)}
            </p>
          </div>
        ))}
        <p className="text-sm text-text-secondary sm:col-span-2">
          {w('此格式支持版本信息对比，可下载原文件查看内容。')}
        </p>
      </div>
    );
  }
  if (!changes)
    return (
      <EmptyState
        icon={FileText}
        title={w('内容较多，暂无法生成差异')}
        description={w('请分别打开两个版本查看正文。')}
      />
    );
  return (
    <div className="min-w-0">
      {previous.name !== current.name && (
        <p className="mb-4 break-words text-sm">
          {previous.name} → {current.name}
        </p>
      )}
      {!hasChanges && (
        <div className="mb-4 rounded-md bg-bg-card p-3 text-sm text-text-secondary">
          {w('两个版本的正文相同。')}
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-4 text-xs text-text-secondary">
        <span className="text-state-success">+ {w('新增内容')}</span>
        <span className="text-state-error">− {w('删除内容')}</span>
      </div>
      <pre className="overflow-x-auto rounded-md border border-border-button font-mono text-sm leading-6 whitespace-pre-wrap break-words">
        {changes.map((change, index) => (
          <span
            key={index}
            className={cn(
              'block border-l-2 border-transparent px-3 py-0.5',
              change.added &&
                'border-l-state-success bg-state-success/10 text-state-success',
              change.removed &&
                'border-l-state-error bg-state-error/10 text-state-error',
            )}
          >
            {change.added ? '+ ' : change.removed ? '− ' : '  '}
            {change.value}
          </span>
        ))}
      </pre>
    </div>
  );
}

export function DocumentHistoryPage({
  library,
  documentId,
  onBack,
}: {
  library: Library;
  documentId: string;
  onBack(): void;
}) {
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const key = [
    'workspace-document-history',
    userId,
    library.teamId,
    library.id,
    documentId,
  ] as const;
  const [filter, setFilter] = useState(HistoryFilter.All);
  const [publishedOnly, setPublishedOnly] = useState(false);
  const [selectedRevision, setSelectedRevision] = useState<number>();
  const [comparisonRevision, setComparisonRevision] = useState<number>();
  const [labelOpen, setLabelOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreExpectedRevision, setRestoreExpectedRevision] =
    useState<number>();
  const [label, setLabel] = useState('');
  const [actionError, setActionError] = useState('');
  const editable = canEdit(library);
  const history = useQuery({
    queryKey: key,
    queryFn: () => listDocumentHistory(library.teamId, library.id, documentId),
    enabled: !!userId && !!documentId,
    retry: false,
    gcTime: 0,
    refetchInterval: 3000,
  });
  const records = history.data?.records ?? [];
  const filtered = records.filter(
    (record) =>
      (filter !== HistoryFilter.Named || !!record.label) &&
      (!publishedOnly || record.published),
  );
  const selected =
    filtered.find((record) => record.revision === selectedRevision) ??
    filtered[0];
  const comparison = records.find(
    (record) =>
      record.revision === comparisonRevision &&
      record.revision !== selected?.revision,
  );
  const detail = useQuery({
    queryKey: [...key, 'detail', selected?.revision],
    queryFn: () =>
      readDocumentRevision(
        library.teamId,
        library.id,
        documentId,
        selected!.revision,
      ),
    enabled: selected !== undefined,
    retry: false,
    gcTime: 0,
  });
  const compareDetail = useQuery({
    queryKey: [...key, 'detail', comparison?.revision],
    queryFn: () =>
      readDocumentRevision(
        library.teamId,
        library.id,
        documentId,
        comparison!.revision,
      ),
    enabled: comparison !== undefined,
    retry: false,
    gcTime: 0,
  });
  const labelMutation = useMutation({
    mutationFn: ({ revision, name }: { revision: number; name: string }) =>
      labelDocumentRevision(
        library.teamId,
        library.id,
        documentId,
        revision,
        name,
      ),
  });
  const restoreMutation = useMutation({
    mutationFn: ({
      revision,
      current,
    }: {
      revision: number;
      current: number;
    }) =>
      restoreDocumentRevision(
        library.teamId,
        library.id,
        documentId,
        revision,
        current,
      ),
  });
  const download = useMutation({
    mutationFn: async (record: WorkspaceDocumentRevision) => {
      const file = await downloadDocumentRevision(
        library.teamId,
        library.id,
        documentId,
        record.revision,
      );
      downloadFileFromBlob(file, record.name);
    },
    onError: (error) => message.error(documentRequestError(error)),
  });
  const busy = labelMutation.isPending || restoreMutation.isPending;

  function selectRecord(revision: number) {
    setSelectedRevision(revision);
    setComparisonRevision(undefined);
  }
  function changeFilter(next: HistoryFilter) {
    setFilter(next);
    setComparisonRevision(undefined);
  }
  function changePublished(checked: boolean | 'indeterminate') {
    setPublishedOnly(checked === true);
    setComparisonRevision(undefined);
  }
  function compare(value: string) {
    setComparisonRevision(value ? Number(value) : undefined);
  }
  function openLabel() {
    if (!selected) return;
    setSelectedRevision(selected.revision);
    setLabel(selected.label || revisionTitle(selected));
    setActionError('');
    setLabelOpen(true);
  }
  function closeLabel(open: boolean) {
    if (!busy) setLabelOpen(open);
  }
  function closeRestore(open: boolean) {
    if (!busy) setRestoreOpen(open);
  }
  function changeLabel(event: React.ChangeEvent<HTMLInputElement>) {
    setLabel(event.target.value);
  }
  function openRestore() {
    if (!selected || !history.data) return;
    setSelectedRevision(selected.revision);
    setRestoreExpectedRevision(history.data.current_revision);
    setActionError('');
    setRestoreOpen(true);
  }
  async function saveLabel(event: React.FormEvent) {
    event.preventDefault();
    if (!selected || !label.trim()) return;
    try {
      await labelMutation.mutateAsync({
        revision: selected.revision,
        name: label.trim(),
      });
      await history.refetch();
      setLabelOpen(false);
      message.success(w('已保存为版本'));
    } catch (error) {
      setActionError(documentRequestError(error));
    }
  }
  async function restore() {
    if (!selected || restoreExpectedRevision === undefined) return;
    try {
      const restored = await restoreMutation.mutateAsync({
        revision: selected.revision,
        current: restoreExpectedRevision,
      });
      setFilter(HistoryFilter.All);
      setPublishedOnly(false);
      setSelectedRevision(restored.revision);
      setComparisonRevision(undefined);
      await history.refetch();
      setRestoreOpen(false);
      message.success(w('已恢复历史记录，索引将自动更新。'));
    } catch (error) {
      setActionError(documentRequestError(error));
    }
  }
  function downloadSelected() {
    if (selected) download.mutate(selected);
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg-base">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border-button px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            aria-label={w('返回文档')}
            title={w('返回文档')}
            onClick={onBack}
          >
            <ArrowLeft className="size-5" />
          </Button>
          <h1 className="shrink-0 text-lg font-semibold">{w('历史记录')}</h1>
          {records[0] && (
            <span
              className="hidden min-w-0 truncate border-l border-border-button pl-3 text-sm text-text-secondary sm:block"
              title={records[0].name}
            >
              {records[0].name}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            variant="outline"
            size="lg"
            onClick={downloadSelected}
            disabled={!selected || download.isPending}
            loading={download.isPending}
            title={w('下载原文件')}
            aria-label={w('下载原文件')}
          >
            <Download />
          </Button>
          {editable && (
            <>
              <Button
                variant="outline"
                size="lg"
                onClick={openLabel}
                disabled={!selected || busy}
              >
                <Tag />
                {w('保存为版本')}
              </Button>
              <Button
                variant="accent"
                size="lg"
                onClick={openRestore}
                disabled={
                  !selected ||
                  selected.revision === history.data?.current_revision ||
                  busy
                }
              >
                <RotateCcw />
                {w('恢复此记录')}
              </Button>
            </>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="flex max-h-64 w-full shrink-0 flex-col overflow-hidden border-b border-border-button md:max-h-none md:w-[272px] md:border-r md:border-b-0">
          <div className="flex shrink-0 items-center gap-4 border-b border-border-button px-4">
            {[
              { value: HistoryFilter.All, label: '全部记录' },
              { value: HistoryFilter.Named, label: '版本' },
            ].map((tab) => (
              <Button
                key={tab.value}
                variant="static"
                size="auto"
                aria-pressed={filter === tab.value}
                className={cn(
                  'h-12 rounded-none border-0 border-b-2 border-transparent px-0',
                  filter === tab.value &&
                    'border-b-accent-primary font-semibold text-text-primary',
                )}
                onClick={() => changeFilter(tab.value)}
              >
                {w(tab.label)}
              </Button>
            ))}
            <span className="ml-auto text-xs text-text-secondary">
              {filtered.length}
            </span>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 border-b border-border-button px-4 py-3 text-xs text-text-secondary">
            <Checkbox
              checked={publishedOnly}
              onCheckedChange={changePublished}
            />
            {w('仅显示已发布的历史记录')}
          </label>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {history.isPending ? (
              <LoadingHistory />
            ) : history.isError ? (
              <EmptyState
                icon={CircleX}
                title={w('无法加载历史记录')}
                description={documentRequestError(history.error)}
              />
            ) : filtered.length ? (
              <div className="divide-y divide-border-button/60">
                {filtered.map((record) => (
                  <RecordRow
                    key={record.revision}
                    record={record}
                    current={record.revision === history.data?.current_revision}
                    active={selected?.revision === record.revision}
                    onSelect={selectRecord}
                  />
                ))}
              </div>
            ) : (
              <EmptyState
                icon={History}
                title={w('暂无历史记录')}
                description=""
              />
            )}
          </div>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-bg-card/60">
          {selected && (
            <div className="sticky top-0 z-10 shrink-0 border-b border-border-button bg-bg-base/95 px-4 py-3 backdrop-blur sm:px-6">
              <div className="mx-auto flex max-w-[900px] flex-wrap items-center gap-2 text-sm text-text-secondary">
                <Badge
                  variant="outline"
                  className="max-w-52 truncate px-3 py-1.5 text-text-primary"
                >
                  {revisionTitle(selected)}
                </Badge>
                <span>{w('与')}</span>
                <SelectWithSearch
                  triggerClassName="w-56"
                  placeholder={w('请选择历史记录')}
                  allowClear
                  value={comparison ? String(comparison.revision) : ''}
                  onChange={compare}
                  options={records
                    .filter((record) => record.revision !== selected.revision)
                    .map((record) => ({
                      value: String(record.revision),
                      label:
                        revisionTitle(record) + ' · ' + revisionDate(record),
                    }))}
                />
                <span>{w('对比')}</span>
              </div>
            </div>
          )}
          {history.isPending ? (
            <LoadingHistory />
          ) : !selected ? (
            <EmptyState
              icon={History}
              title={w('暂无历史记录')}
              description={
                history.isError ? documentRequestError(history.error) : ''
              }
            />
          ) : detail.isPending || (comparison && compareDetail.isPending) ? (
            <LoadingHistory />
          ) : detail.isError || (comparison && compareDetail.isError) ? (
            <EmptyState
              icon={CircleX}
              title={w('无法读取历史版本')}
              description={documentRequestError(
                detail.error || compareDetail.error,
              )}
            />
          ) : (
            detail.data && (
              <div className="mx-auto w-full max-w-[940px] p-4 sm:px-6 sm:py-8">
                <article className="min-h-[62vh] min-w-0 rounded-lg border border-border-button bg-bg-base px-5 py-7 sm:px-10 sm:py-10">
                  <h2 className="mb-2 break-words text-2xl font-semibold">
                    {detail.data.name}
                  </h2>
                  <p className="mb-7 text-xs text-text-secondary">
                    {revisionTitle(selected)} · {revisionDate(selected)}
                  </p>
                  {comparison && compareDetail.data ? (
                    <RevisionComparison
                      previous={compareDetail.data}
                      current={detail.data}
                    />
                  ) : (
                    <HistoryPreview
                      key={detail.data.revision}
                      record={detail.data}
                      library={library}
                      documentId={documentId}
                      userId={userId}
                      onDownload={download.mutate}
                    />
                  )}
                </article>
              </div>
            )
          )}
        </main>
      </div>
      <Dialog open={labelOpen} onOpenChange={closeLabel}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{w('保存为版本')}</DialogTitle>
            <DialogDescription>
              {w('为这条历史记录填写一个便于查找的名称。')}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={saveLabel}>
            <label className="block space-y-2 text-sm font-medium">
              {w('版本名称')}
              <Input
                value={label}
                onChange={changeLabel}
                maxLength={120}
                required
                autoFocus
              />
            </label>
            {actionError && (
              <p role="alert" className="text-sm text-state-error">
                {actionError}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLabelOpen(false)}
                disabled={busy}
              >
                {w('取消')}
              </Button>
              <Button
                type="submit"
                variant="accent"
                disabled={!label.trim()}
                loading={labelMutation.isPending}
              >
                {w('保存')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={restoreOpen} onOpenChange={closeRestore}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{w('恢复此记录')}</DialogTitle>
            <DialogDescription>
              {w(
                '恢复将创建一个新的文档版本并重新更新索引。现有历史记录将保留，未发布的协同草稿将被替换。',
              )}
            </DialogDescription>
          </DialogHeader>
          {selected && (
            <div className="rounded-lg bg-bg-card p-3 text-sm">
              {revisionTitle(selected)} · {revisionDate(selected)}
            </div>
          )}
          {actionError && (
            <p role="alert" className="text-sm text-state-error">
              {actionError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRestoreOpen(false)}
              disabled={busy}
            >
              {w('取消')}
            </Button>
            <Button
              variant="accent"
              onClick={restore}
              loading={restoreMutation.isPending}
            >
              {w('确认恢复')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
