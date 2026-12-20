import { w } from '@/locales/workspace-language';
import { TruncatedText } from '@/components/truncated-text';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatFileSize } from '@/utils/common-util';
import {
  CircleCheck,
  CircleX,
  FileUp,
  FolderOpen,
  LoaderCircle,
  Play,
  RotateCcw,
  UploadCloud,
  X,
} from 'lucide-react';
import { ChangeEvent, DragEvent, useRef, useState } from 'react';
import { EmptyState, FileName, PageHeading } from '../shared/components';
import {
  belongsToScope,
  ImportEntry,
  ImportStatus,
  useImportQueue,
} from './import-state';
import { canEdit, Library, Team, useWorkspace } from '../shared/model';

function QueueRow({
  entry,
  editable,
}: {
  entry: ImportEntry;
  editable: boolean;
}) {
  const remove = useImportQueue((state) => state.remove);
  const retry = useImportQueue((state) => state.retry);
  function handleRemove() {
    remove(entry.id);
  }
  function handleRetry() {
    retry(entry.id);
  }
  return (
    <TableRow>
      <TableCell className="py-3">
        <FileName name={entry.name} />
      </TableCell>
      <TableCell className="whitespace-nowrap text-text-secondary">
        {formatFileSize(entry.bytes)}
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Progress value={entry.progress} className="h-1.5 grow" />
          <span className="w-9 text-right text-xs tabular-nums text-text-secondary">
            {entry.progress}%
          </span>
        </div>
      </TableCell>
      <TableCell>
        <Badge
          variant={
            entry.status === ImportStatus.Success
              ? 'success'
              : entry.status === ImportStatus.Failed
                ? 'destructive'
                : 'secondary'
          }
          className="gap-1 whitespace-nowrap"
        >
          {entry.status === ImportStatus.Running && (
            <LoaderCircle className="size-3 animate-spin text-accent-primary" />
          )}
          {entry.status === ImportStatus.Success && (
            <CircleCheck className="size-3" />
          )}
          {entry.status === ImportStatus.Failed && (
            <CircleX className="size-3" />
          )}
          {w(entry.status)}
        </Badge>
        {entry.phase && (
          <p className="mt-1 text-xs text-text-secondary break-words">
            {w(entry.phase)}
          </p>
        )}
        {entry.reason && (
          <p
            className="mt-1 line-clamp-3 text-xs text-state-error break-all"
            title={w(entry.reason)}
          >
            {w(entry.reason)}
          </p>
        )}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end">
          {editable && entry.status === ImportStatus.Failed && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleRetry}
              aria-label={w('重试 {{v0}}', { v0: entry.name })}
              title={
                entry.documentId ? w('重新检查解析状态') : w('重新上传文件')
              }
            >
              <RotateCcw />
            </Button>
          )}
          {entry.status !== ImportStatus.Running && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleRemove}
              aria-label={w('移除 {{v0}}', { v0: entry.name })}
              title={w('移除队列记录')}
            >
              <X />
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function ImportPage({
  library,
  team,
  onDocuments,
}: {
  library: Library;
  team: Team;
  onDocuments: () => void;
}) {
  const [replaceExisting, setReplaceExisting] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement | null>(null);
  const userId = useWorkspace((state) => state.user?.id) ?? '';
  const entries = useImportQueue((state) => state.entries);
  const enqueue = useImportQueue((state) => state.enqueue);
  const startImport = useImportQueue((state) => state.start);
  const scope = { userId, teamId: team.id, libraryId: library.id };
  const editable = canEdit(library) && Boolean(userId);
  const queue = entries.filter((entry) => belongsToScope(entry, scope));
  const waiting = queue.filter(
    (entry) => entry.status === ImportStatus.Waiting,
  ).length;
  const running = queue.filter(
    (entry) => entry.status === ImportStatus.Running,
  ).length;
  const success = queue.filter(
    (entry) => entry.status === ImportStatus.Success,
  ).length;
  const failure = queue.filter(
    (entry) => entry.status === ImportStatus.Failed,
  ).length;
  const progress = queue.length
    ? Math.round(
        queue.reduce((sum, entry) => sum + entry.progress, 0) / queue.length,
      )
    : 0;
  function addFiles(files: FileList) {
    if (editable) enqueue(scope, Array.from(files));
  }
  function handleFileSelection(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files?.length) addFiles(event.target.files);
    event.target.value = '';
  }
  function openFiles() {
    filePicker.current?.click();
  }
  function openFolder() {
    folderPicker.current?.click();
  }
  function setFolderPicker(element: HTMLInputElement | null) {
    folderPicker.current = element;
    element?.setAttribute('webkitdirectory', '');
    element?.setAttribute('directory', '');
  }
  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
  }
  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (event.dataTransfer.files.length) addFiles(event.dataTransfer.files);
  }
  function changeReplace(checked: boolean | 'indeterminate') {
    setReplaceExisting(checked === true);
  }
  function handleStart() {
    if (editable) void startImport(scope, replaceExisting);
  }
  return (
    <>
      <PageHeading
        title={w('本地批量导入')}
        description={w('选择多个本地文件或整个文件夹，集中查看导入进度。')}
        action={
          <Button size="lg" variant="outline" onClick={onDocuments}>
            {w('返回文档列表') + ' '}
          </Button>
        }
      />
      <Card className="bg-bg-base p-4 shadow-none">
        <div className="mb-4 flex flex-wrap items-center gap-2.5 text-sm">
          <span className="text-text-secondary">{w('导入目标')}</span>
          <Badge variant="secondary" className="min-w-0 max-w-[40%]">
            <TruncatedText className="truncate" tooltip={team.name}>
              {team.name}
            </TruncatedText>
          </Badge>
          <span className="text-text-disabled">/</span>
          <TruncatedText
            className="min-w-0 truncate font-medium"
            tooltip={library.name}
          >
            {library.name}
          </TruncatedText>
          <span className="ml-auto text-xs text-text-secondary">
            {editable ? w('实际导入与向量化') : w('当前角色只读')}
          </span>
        </div>
        <div
          className="rounded-xl border border-dashed border-border-default bg-bg-card/40 px-6 py-8 text-center"
          onDrop={handleDrop}
          onDragOver={handleDragOver}
        >
          <UploadCloud className="mx-auto size-9 text-accent-primary" />
          <h2 className="mt-3 text-base font-semibold">
            {w('将本地文档拖拽到此处')}
          </h2>
          <p className="mt-2 text-sm text-text-secondary">
            {w('支持 PDF、Word、Excel、PPT、Markdown、图片等常见文件类型') +
              ' '}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Button
              variant="accent"
              className="dark:text-bg-base"
              disabled={!editable}
              onClick={openFiles}
            >
              <FileUp />
              {w('选择多个文件') + ' '}
            </Button>
            <Button disabled={!editable} variant="outline" onClick={openFolder}>
              <FolderOpen />
              {w('选择整个文件夹') + ' '}
            </Button>
          </div>
          <input
            type="file"
            multiple
            disabled={!editable}
            ref={filePicker}
            onChange={handleFileSelection}
            className="hidden"
            aria-label={w('选择多个本地文件')}
          />
          <input
            type="file"
            multiple
            disabled={!editable}
            ref={setFolderPicker}
            onChange={handleFileSelection}
            className="hidden"
            aria-label={w('选择本地文件夹')}
          />
        </div>
      </Card>
      <Card className="overflow-hidden bg-bg-base shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold">
              {w('导入队列')}{' '}
              <span className="ml-1 text-sm font-normal text-text-secondary">
                ({queue.length})
              </span>
            </h2>
            <p className="mt-1 text-xs text-text-secondary">
              {w('上传、解析、向量化完成后标记成功') + ' '}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-text-secondary">
              <Checkbox
                checked={replaceExisting}
                onCheckedChange={changeReplace}
                disabled={!editable || running > 0}
              />
              {w('替换同目录同名文件')}
            </label>
            <Button
              variant="accent"
              className="dark:text-bg-base"
              onClick={handleStart}
              disabled={!editable || !waiting}
            >
              <Play />
              {w('开始导入')}
              {waiting > 0 && ` (${waiting})`}
            </Button>
          </div>
        </div>
        <div className="mx-5 mb-4 rounded-xl border border-border-button bg-bg-card/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                {w('总进度')}{' '}
                <strong className="ml-1 tabular-nums">{progress}%</strong>
              </span>
              <span className="text-text-secondary">
                {waiting}
                {' ' + w('待导入')}
              </span>
              <span className="text-accent-primary">
                {running}
                {' ' + w('导入中')}
              </span>
              <span className="text-state-success">
                {success}
                {' ' + w('成功')}
              </span>
              <span className="text-state-error">
                {failure}
                {' ' + w('失败')}
              </span>
            </div>
          </div>
          <Progress value={progress} className="mt-3 h-2" />
        </div>
        {queue.length ? (
          <Table
            className="min-w-[650px] table-fixed"
            rootClassName="rounded-none"
          >
            <TableHeader>
              <TableRow className="bg-bg-card">
                <TableHead className="h-10 w-[36%]">{w('文件名称')}</TableHead>
                <TableHead className="h-10 w-[13%]">{w('大小')}</TableHead>
                <TableHead className="h-10 w-[22%]">{w('进度')}</TableHead>
                <TableHead className="h-10 w-[18%]">{w('状态')}</TableHead>
                <TableHead className="h-10 text-right">{w('操作')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {queue.map((entry) => (
                <QueueRow key={entry.id} entry={entry} editable={editable} />
              ))}
            </TableBody>
          </Table>
        ) : (
          <div className="p-5 pt-0">
            <EmptyState
              icon={FileUp}
              title={w('导入队列为空')}
              description={
                editable
                  ? w('选择本地文件或文件夹后开始导入。')
                  : w('当前角色没有导入权限。')
              }
            />
          </div>
        )}
        <p className="border-t border-border-button px-5 py-3 text-xs text-text-secondary">
          {w(
            '上传阶段占总进度的 30%，解析与向量化占 70%。失败后可重试；已上传的文件会保留。',
          ) + ' '}
        </p>
      </Card>
    </>
  );
}
