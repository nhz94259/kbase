import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import {
  DynamicForm,
  type DynamicFormRef,
  type FormFieldConfig,
} from '@/components/dynamic-form';
import { w } from '@/locales/workspace-language';
import { documentRequestError } from '@/services/knowledge-workspace-document-service';
import {
  DataSourceFormDefaultValues,
  getDataSourceFormBaseFields,
  getDataSourceFieldsWithExtras,
  useDataSourceInfo,
  type DataSourceKey,
} from '@/pages/user-setting/data-source/constant';
import { getCategorizedDataSourceKeys } from '@/pages/user-setting/data-source/backend-adapter';
import {
  Clock,
  Database,
  History,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldValues } from 'react-hook-form';
import { canAdmin, type Library } from '../shared/model';
import { featureRequest, text, useFeatureList, type Row } from './api';
import {
  ControlClass,
  FeatureEmpty,
  FeatureError,
  FeatureHeading,
  RunStatus,
  timestamp,
} from './panel';

function SourceForm({
  kind,
  path,
  onDone,
}: {
  kind: string;
  path: string;
  onDone(): void;
}) {
  const { t } = useTranslation();
  const { dataSourceInfo } = useDataSourceInfo();
  const ref = useRef<DynamicFormRef>(null);
  const [interval, setInterval] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tested, setTested] = useState(false);
  const fields = useMemo(
    () =>
      [
        ...getDataSourceFormBaseFields(t),
        ...getDataSourceFieldsWithExtras(t, kind as DataSourceKey),
      ].filter(
        (field) => field.name !== 'config.sync_deleted_files',
      ) as FormFieldConfig[],
    [t, kind],
  );
  const defaults = useMemo<FieldValues>(
    () => ({
      ...DataSourceFormDefaultValues[
        kind as keyof typeof DataSourceFormDefaultValues
      ],
      source: kind,
    }),
    [kind],
  );
  async function submit(testOnly: boolean) {
    const valid = await ref.current?.trigger();
    if (!valid) return;
    const values = ref.current?.getFilteredValues();
    setBusy(true);
    setError('');
    setTested(false);
    try {
      await featureRequest(path + (testOnly ? '/test' : ''), {
        name: values.name,
        kind,
        config: values.config,
        interval_seconds: interval,
      });
      if (testOnly) setTested(true);
      else onDone();
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 border-b border-border-button pb-3">
        <span className="size-7">
          {dataSourceInfo[kind as DataSourceKey]?.icon || <Database />}
        </span>
        <strong>{dataSourceInfo[kind as DataSourceKey]?.name || kind}</strong>
      </div>
      <FeatureError message={error} />
      <div className="max-h-[52vh] overflow-y-auto pr-2">
        <DynamicForm.Root
          ref={ref}
          fields={fields}
          defaultValues={defaults}
          onSubmit={() => {}}
          labelClassName="font-normal"
        />
      </div>
      <label className="flex items-center justify-between gap-3 border-t border-border-button pt-3 text-sm">
        {w('同步频率')}{' '}
        <select
          className={ControlClass}
          value={interval}
          onChange={(e) => setInterval(Number(e.target.value))}
        >
          <option value={0}>{w('手动同步')}</option>
          <option value={60}>{w('每分钟')}</option>
          <option value={300}>{w('每 5 分钟')}</option>
          <option value={3600}>{w('每小时')}</option>
          <option value={86400}>{w('每天')}</option>
        </select>
      </label>
      <div className="flex justify-between items-center gap-2">
        <Button variant="outline" disabled={busy} onClick={() => submit(true)}>
          <RefreshCw />
          {w('测试连接')}
        </Button>
        {tested && (
          <span role="status" className="text-sm text-accent-primary">
            {w('连接成功')}
          </span>
        )}
        <Button variant="accent" disabled={busy} onClick={() => submit(false)}>
          {w('添加数据源')}
        </Button>
      </div>
    </div>
  );
}
export function SourcesPanel({
  root,
  library,
  scope,
}: {
  root: string;
  library?: Library;
  scope?: React.ReactNode;
}) {
  const path =
    library && canAdmin(library)
      ? `${root}/libraries/${library.id}/sources`
      : '';
  const list = useFeatureList<Row>(path);
  const catalog = useFeatureList<string>(path ? path + '/catalog' : '');
  const { t } = useTranslation();
  const { dataSourceInfo } = useDataSourceInfo();
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState('');
  const [condition, setCondition] = useState('');
  const [editing, setEditing] = useState<Row>();
  const [sourceName, setSourceName] = useState('');
  const [interval, setInterval] = useState(0);
  const [logs, setLogs] = useState<Row>();
  const runs = useFeatureList<Row>(
    logs && path ? path + '/' + text(logs.id) + '/runs' : '',
  );
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const groups = useMemo(
    () =>
      getCategorizedDataSourceKeys(
        catalog.rows.filter((key) => key in dataSourceInfo) as DataSourceKey[],
      ),
    [catalog.rows, dataSourceInfo],
  );
  useEffect(() => {
    if (!path) return;
    const timer = window.setInterval(list.refresh, 10000);
    return () => window.clearInterval(timer);
  }, [path, list.refresh]);
  function openEdit(source: Row) {
    setEditing(source);
    setSourceName(text(source.name));
    setInterval(Number(source.interval_seconds));
    setError('');
  }
  async function sync(id: string) {
    setPending(id);
    setError('');
    try {
      await featureRequest(path + '/' + id + '/sync', {});
      list.refresh();
      runs.refresh();
    } catch (e) {
      setError(documentRequestError(e));
      list.refresh();
    } finally {
      setPending('');
    }
  }
  async function save() {
    if (!editing) return;
    setPending(text(editing.id));
    setError('');
    try {
      await featureRequest(
        path + '/' + text(editing.id),
        { name: sourceName, interval_seconds: interval },
        'PATCH',
      );
      setEditing(undefined);
      list.refresh();
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setPending('');
    }
  }
  async function remove(id: string) {
    try {
      await featureRequest(path + '/' + id, undefined, 'DELETE');
      list.refresh();
    } catch (e) {
      setError(documentRequestError(e));
    }
  }
  if (!path)
    return (
      <div className="space-y-5">
        <FeatureHeading title="数据源同步" actions={scope} />
        <FeatureEmpty message="请选择有管理权限的知识库配置数据源。" />
      </div>
    );
  return (
    <div className="space-y-5">
      <FeatureHeading
        title="数据源同步"
        description="连接外部知识源，增量同步到当前知识库。"
        actions={
          <>
            {scope}
            <Button variant="outline" onClick={list.refresh}>
              <RefreshCw />
              {w('刷新')}
            </Button>
            <Button
              variant="accent"
              onClick={() => {
                setKind('');
                setAdding(true);
              }}
            >
              <Plus />
              {w('添加数据源')}
            </Button>
          </>
        }
      />
      <FeatureError message={error || list.error || catalog.error} />
      {list.rows.length ? (
        <div className="overflow-x-auto rounded-lg border border-border-button">
          <table className="w-full text-left text-sm">
            <thead className="bg-bg-card text-xs text-text-secondary">
              <tr>
                <th className="p-4 font-medium">{w('数据源名称')}</th>
                <th className="p-4 font-medium">{w('同步频率')}</th>
                <th className="p-4 font-medium">{w('状态')}</th>
                <th className="p-4 font-medium">{w('最近同步')}</th>
                <th className="p-4 text-right font-medium">{w('操作')}</th>
              </tr>
            </thead>
            <tbody>
              {list.rows.map((row) => {
                const id = text(row.id);
                const info = dataSourceInfo[text(row.kind) as DataSourceKey];
                return (
                  <tr className="border-t border-border-button" key={id}>
                    <td className="p-4">
                      <div className="flex items-center gap-3">
                        <span className="size-7 shrink-0">
                          {info?.icon || <Database />}
                        </span>
                        <div>
                          <p className="font-medium">{text(row.name)}</p>
                          <p className="text-xs text-text-secondary">
                            {info?.name || text(row.kind)}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="p-4 whitespace-nowrap text-text-secondary">
                      <span className="flex gap-1.5 items-center">
                        <Clock className="size-4" />
                        {Number(row.interval_seconds)
                          ? `${Math.round(Number(row.interval_seconds) / 60)} ${w('分钟')}`
                          : w('手动同步')}
                      </span>
                    </td>
                    <td className="p-4">
                      <RunStatus
                        status={
                          row.running || pending === id
                            ? 'running'
                            : text(row.last_status)
                        }
                      />
                    </td>
                    <td className="p-4 whitespace-nowrap text-xs text-text-secondary">
                      {timestamp(row.last_sync)}
                    </td>
                    <td className="p-4">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!!pending || Boolean(row.running)}
                          onClick={() => sync(id)}
                        >
                          <RefreshCw />
                          {w('同步')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setLogs(row)}
                          aria-label={w('同步日志')}
                        >
                          <History />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => openEdit(row)}
                          aria-label={w('编辑')}
                        >
                          <Pencil />
                        </Button>
                        <ConfirmDeleteDialog
                          title={w('删除数据源')}
                          onOk={() => remove(id)}
                        >
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={Boolean(row.running) || pending === id}
                            aria-label={w('删除数据源')}
                          >
                            <Trash2 />
                          </Button>
                        </ConfirmDeleteDialog>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <FeatureEmpty
          loading={list.loading}
          message="尚未连接数据源"
          action={
            <Button variant="outline" onClick={() => setAdding(true)}>
              <Plus />
              {w('添加数据源')}
            </Button>
          }
        />
      )}
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{w('添加数据源')}</DialogTitle>
            <DialogDescription>
              {w('选择连接器并配置访问参数。')}
            </DialogDescription>
          </DialogHeader>
          {kind ? (
            <>
              <Button
                variant="ghost"
                className="w-fit"
                onClick={() => setKind('')}
              >
                {w('返回连接器列表')}
              </Button>
              <SourceForm
                key={kind}
                kind={kind}
                path={path}
                onDone={() => {
                  setAdding(false);
                  setKind('');
                  list.refresh();
                }}
              />
            </>
          ) : (
            <>
              <Input
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                placeholder={w('搜索数据源')}
              />
              <div className="max-h-[58vh] overflow-y-auto space-y-4 pr-1">
                {groups.map((group) => {
                  const rows = group.sources.filter((key) =>
                    (dataSourceInfo[key]?.name || key)
                      .toLowerCase()
                      .includes(condition.toLowerCase()),
                  );
                  if (!rows.length) return null;
                  return (
                    <section key={group.category}>
                      <h3 className="mb-2 text-xs font-medium text-text-secondary">
                        {t('setting.dataSourceCategories.' + group.category, {
                          defaultValue: group.category,
                        })}
                      </h3>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {rows.map((key) => (
                          <button
                            className="flex cursor-default items-center gap-2.5 rounded-md border border-border-button p-3 text-left hover:border-accent-primary/40 hover:bg-accent-primary/5"
                            key={key}
                            onClick={() => setKind(key)}
                          >
                            <span className="size-6 shrink-0">
                              {dataSourceInfo[key]?.icon || <Database />}
                            </span>
                            <span className="text-sm font-medium">
                              {dataSourceInfo[key]?.name || key}
                            </span>
                          </button>
                        ))}
                      </div>
                    </section>
                  );
                })}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{w('编辑数据源')}</DialogTitle>
          </DialogHeader>
          <label className="space-y-1 text-sm">
            {w('数据源名称')}
            <Input
              value={sourceName}
              onChange={(e) => setSourceName(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            {w('同步频率')}
            <select
              className={`w-full ${ControlClass}`}
              value={interval}
              onChange={(e) => setInterval(Number(e.target.value))}
            >
              <option value={0}>{w('手动同步')}</option>
              <option value={60}>{w('每分钟')}</option>
              <option value={300}>{w('每 5 分钟')}</option>
              <option value={3600}>{w('每小时')}</option>
              <option value={86400}>{w('每天')}</option>
            </select>
          </label>
          <Button
            variant="accent"
            disabled={!!pending || !sourceName.trim()}
            onClick={save}
          >
            {w('保存')}
          </Button>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!logs}
        onOpenChange={(open) => {
          if (!open) setLogs(undefined);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {w('同步日志')} · {text(logs?.name)}
            </DialogTitle>
          </DialogHeader>
          <FeatureError message={runs.error} />
          {runs.rows.length ? (
            <div className="max-h-[55vh] overflow-y-auto divide-y divide-border-button">
              {runs.rows.map((row) => (
                <div key={text(row.id)} className="py-3 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-sm">{timestamp(row.started_at)}</span>
                    <RunStatus status={text(row.status)} />
                  </div>
                  <p className="text-xs text-text-secondary">
                    {w('新增')} {Number(row.created)} · {w('更新')}{' '}
                    {Number(row.updated)} · {w('未变化')}{' '}
                    {Number(row.unchanged)} · {w('跳过')} {Number(row.skipped)}
                  </p>
                  {!!row.message && (
                    <p className="text-xs text-state-error">
                      {text(row.message)}
                    </p>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <FeatureEmpty loading={runs.loading} message="暂无同步记录" />
          )}
          <Button variant="outline" onClick={runs.refresh}>
            <RefreshCw />
            {w('刷新')}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
