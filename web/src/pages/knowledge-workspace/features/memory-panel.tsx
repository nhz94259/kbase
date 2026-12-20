import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { w } from '@/locales/workspace-language';
import { documentRequestError } from '@/services/knowledge-workspace-document-service';
import { Brain, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { canEdit, type Team } from '../shared/model';
import {
  featureRequest,
  readRows,
  text,
  useFeatureList,
  type Row,
} from './api';
import { FeatureEmpty, FeatureError, FeatureHeading, timestamp } from './panel';

export function MemoryPanel({ root, team }: { root: string; team: Team }) {
  const path = root + '/memory';
  const list = useFeatureList<Row>(path);
  const [editing, setEditing] = useState<Row>();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Row[]>();
  const [body, setBody] = useState('');
  const [extract, setExtract] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = canEdit(team);
  function open(item: Row = {}) {
    setEditing(item);
    setBody(text(item.text));
    setExtract(!!item.facts);
    setError('');
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      const id = text(editing?.id);
      await featureRequest(
        path + (id ? '/' + id : ''),
        { text: body, extract },
        id ? 'PUT' : 'POST',
      );
      setEditing(undefined);
      list.refresh();
      setMatches(undefined);
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    try {
      await featureRequest(path + '/' + id, undefined, 'DELETE');
      list.refresh();
      setMatches(undefined);
    } catch (e) {
      setError(documentRequestError(e));
    }
  }
  async function search() {
    if (!query.trim()) {
      setMatches(undefined);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setMatches(await featureRequest<Row[]>(path + '/query', { query }));
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy(false);
    }
  }
  const rows = matches ?? list.rows;
  return (
    <div className="space-y-5">
      <FeatureHeading
        title="Memory"
        description="维护团队共享记忆，供 Agent 检索和使用。"
        actions={
          <Button variant="accent" disabled={!editable} onClick={() => open()}>
            <Plus />
            {w('新增记忆')}
          </Button>
        }
      />
      <div className="flex items-center gap-3">
        <div className="flex flex-1 max-w-lg items-center gap-2">
          <Input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value) setMatches(undefined);
            }}
            placeholder={w('输入记忆内容或检索问题')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                void search();
            }}
          />
          <Button
            variant="outline"
            disabled={busy || !query.trim()}
            onClick={search}
          >
            <Search />
            {w('检索记忆')}
          </Button>
        </div>
        <span className="ml-auto text-xs text-text-secondary">
          {rows.length} {w('条记忆')}
        </span>
      </div>
      <FeatureError message={editing ? list.error : error || list.error} />
      {rows.length ? (
        <div className="overflow-hidden rounded-lg border border-border-button">
          <div className="grid grid-cols-[minmax(0,1fr)_160px_100px] items-center gap-3 bg-bg-card px-4 py-3 text-xs font-medium text-text-secondary">
            <span>{w('记忆内容')}</span>
            <span>{w('更新时间')}</span>
            <span className="text-right">{w('操作')}</span>
          </div>
          {rows.map((row) => (
            <article
              key={text(row.id)}
              className="grid grid-cols-[minmax(0,1fr)_160px_100px] items-start gap-3 border-t border-border-button px-4 py-4"
            >
              <div className="flex min-w-0 gap-3">
                <span className="h-fit rounded-md bg-accent-primary/10 p-2 text-accent-primary">
                  <Brain className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="whitespace-pre-wrap break-words text-sm leading-6">
                    {text(row.text)}
                  </p>
                  {!!readRows(row.facts).length && (
                    <details className="mt-2">
                      <summary className="text-xs text-text-secondary">
                        {readRows(row.facts).length} {w('条结构化事实')}
                      </summary>
                      {readRows(row.facts).map((fact, index) => (
                        <p
                          key={index}
                          className="mt-1 break-words text-xs text-text-secondary"
                        >
                          {text(fact.Content) || text(fact.Text)}
                        </p>
                      ))}
                    </details>
                  )}
                  {typeof row.score === 'number' && (
                    <Badge variant="outline" className="mt-2">
                      {w('相关分数')} {row.score.toFixed(4)}
                    </Badge>
                  )}
                </div>
              </div>
              <div className="text-xs text-text-secondary pt-1">
                {timestamp(row.updated_at || row.created_at)}
              </div>
              <div className="flex justify-end gap-1">
                {editable && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => open(row)}
                      aria-label={w('编辑')}
                    >
                      <Pencil />
                    </Button>
                    <ConfirmDeleteDialog
                      title={w('删除记忆')}
                      onOk={() => remove(text(row.id))}
                    >
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={w('删除记忆')}
                      >
                        <Trash2 />
                      </Button>
                    </ConfirmDeleteDialog>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <FeatureEmpty
          loading={list.loading}
          message={matches ? '未检索到相关记忆' : '暂无团队记忆'}
          action={
            editable &&
            !matches && (
              <Button variant="outline" onClick={() => open()}>
                <Plus />
                {w('新增记忆')}
              </Button>
            )
          }
        />
      )}
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open && !busy) setEditing(undefined);
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {w(editing?.id ? '编辑记忆' : '新增记忆')}
            </DialogTitle>
            <DialogDescription>
              {w('该记忆将自动向量化，供团队成员检索。')}
            </DialogDescription>
          </DialogHeader>
          <FeatureError message={error} />
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={7}
            maxLength={4000}
            placeholder={w('输入记忆内容')}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={extract}
              onChange={(e) => setExtract(e.target.checked)}
            />
            {w('提取结构化事实')}
          </label>
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(undefined)}
            >
              {w('取消')}
            </Button>
            <Button
              variant="accent"
              disabled={busy || !body.trim()}
              onClick={save}
            >
              {w(busy ? '运行中' : '保存记忆')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
