import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import message from '@/components/ui/message';
import type { WorkspaceLibraryToken } from '@/interfaces/database/knowledge-workspace';
import { w } from '@/locales/workspace-language';
import { workspaceService } from '@/services/knowledge-workspace-service';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Copy, KeyRound, Plus } from 'lucide-react';
import { type ChangeEvent, type FormEvent, useState } from 'react';
import { errorMessage, type Library, useWorkspace } from '../shared/model';

const LibraryTokenKeys = {
  list: (userId: string | undefined, library: Library) =>
    ['workspace-library-tokens', userId, library.teamId, library.id] as const,
};

function TokenRow({
  token,
  disabled,
  onRevoke,
}: {
  token: WorkspaceLibraryToken;
  disabled: boolean;
  onRevoke: (token: WorkspaceLibraryToken) => void;
}) {
  const expired =
    !!token.expires_at && dayjs(token.expires_at).isBefore(dayjs());
  function requestRevoke() {
    onRevoke(token);
  }
  return (
    <TableRow>
      <TableCell>
        <div className="max-w-48 truncate font-medium" title={token.name}>
          {token.name}
        </div>
        <div className="font-mono text-xs text-text-secondary">
          {token.token_hint}
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs text-text-secondary">
        <div>{dayjs(token.created_at).format('YYYY-MM-DD HH:mm')}</div>
        <div>
          {token.expires_at
            ? dayjs(token.expires_at).format('YYYY-MM-DD')
            : w('永不过期')}
        </div>
      </TableCell>
      <TableCell>
        <Badge
          variant="secondary"
          className={
            token.revoked_at || expired
              ? 'text-text-secondary'
              : 'text-accent-primary'
          }
        >
          {token.revoked_at ? w('已撤销') : expired ? w('已过期') : w('有效')}
        </Badge>
      </TableCell>
      <TableCell className="text-right">
        {!token.revoked_at && (
          <Button
            variant="ghost"
            size="sm"
            className="text-state-error"
            disabled={disabled}
            onClick={requestRevoke}
          >
            {w('撤销 Token')}
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

export function LibraryTokensDialog({
  library,
  onClose,
}: {
  library: Library;
  onClose: () => void;
}) {
  const userId = useWorkspace((state) => state.user?.id);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('90');
  const [issued, setIssued] = useState('');
  const [revoking, setRevoking] = useState<WorkspaceLibraryToken>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const tokens = useQuery({
    queryKey: LibraryTokenKeys.list(userId, library),
    queryFn: () =>
      workspaceService.listLibraryTokens(library.teamId, library.id),
    gcTime: 0,
  });
  const endpoint = `${window.location.origin}/api/v1/knowledge-workspace/teams/${library.teamId}/query`;
  const sample = `curl -X POST "${endpoint}" \\\n  -H "Authorization: Bearer YOUR_LIBRARY_TOKEN" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ dataset_ids: [library.id], query: w('查询内容'), top_k: 5 })}'`;

  function changeName(event: ChangeEvent<HTMLInputElement>) {
    setName(event.target.value);
  }
  function handleClose(open: boolean) {
    if (!open && !pending) onClose();
  }
  function cancelRevoke() {
    setRevoking(undefined);
  }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setPending(true);
    try {
      const result = await workspaceService.createLibraryToken(
        library.teamId,
        library.id,
        name.trim(),
        expiry === 'never' ? null : Number(expiry),
      );
      setIssued(result.token);
      setName('');
      await tokens.refetch();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  async function revoke() {
    if (!revoking) return;
    setPending(true);
    setError('');
    try {
      await workspaceService.revokeLibraryToken(
        library.teamId,
        library.id,
        revoking.id,
      );
      setRevoking(undefined);
      setIssued('');
      await tokens.refetch();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      message.success(w('已复制'));
    } catch {
      message.error(w('复制失败，请手动复制。'));
    }
  }
  function copyToken() {
    void copy(issued);
  }
  function copyExample() {
    void copy(sample);
  }
  function dismissIssued() {
    setIssued('');
  }

  return (
    <Dialog open onOpenChange={handleClose}>
      <DialogContent
        className="max-h-[90vh] max-w-3xl overflow-y-auto"
        closeDisabled={pending}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-5 text-accent-primary" />{' '}
            {w('API Token 管理')}
          </DialogTitle>
          <DialogDescription>
            {library.name} · {w('Token 仅允许外部检索此知识库及读取命中图片。')}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={create}
          className="grid gap-3 rounded-md border border-border-button p-4 sm:grid-cols-[1fr_136px_auto] sm:items-end"
        >
          <label className="grid gap-1.5 text-sm">
            {w('Token 名称')}
            <Input
              value={name}
              onChange={changeName}
              maxLength={100}
              placeholder={w('例如：客服机器人')}
              disabled={pending || !!issued}
              required
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            {w('有效期')}
            <SelectWithSearch
              value={expiry}
              onChange={setExpiry}
              disabled={pending || !!issued}
              triggerClassName="w-full"
              options={[
                { value: '30', label: w('30 天') },
                { value: '90', label: w('90 天') },
                { value: '365', label: w('365 天') },
                { value: 'never', label: w('永不过期') },
              ]}
            />
          </label>
          <Button
            type="submit"
            variant="accent"
            disabled={!name.trim() || pending || !!issued}
          >
            <Plus className="size-4" /> {w('创建 Token')}
          </Button>
        </form>
        {issued && (
          <div className="grid gap-2 rounded-md border border-accent-primary/30 bg-accent-primary/5 p-4">
            <p className="font-medium text-accent-primary">
              {w('Token 已创建，仅此一次显示完整内容，请立即复制保存。')}
            </p>
            <div className="flex gap-2">
              <Input
                aria-label={w('完整 Token')}
                readOnly
                value={issued}
                className="font-mono text-xs"
              />
              <Button variant="outline" onClick={copyToken}>
                <Copy className="size-4" /> {w('复制 Token')}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="justify-self-end"
              onClick={dismissIssued}
            >
              {w('完成')}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-state-error">
            {error}
          </p>
        )}
        <div className="overflow-auto rounded-md border border-border-button">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{w('名称')}</TableHead>
                <TableHead>{w('创建时间 / 到期时间')}</TableHead>
                <TableHead>{w('状态')}</TableHead>
                <TableHead className="text-right">{w('操作')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.isPending ? (
                <TableRow>
                  <TableCell
                    colSpan={4}
                    className="text-center text-text-secondary"
                  >
                    {w('正在加载…')}
                  </TableCell>
                </TableRow>
              ) : tokens.isError ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-state-error">
                    {errorMessage(tokens.error)}
                  </TableCell>
                </TableRow>
              ) : tokens.data.length ? (
                tokens.data.map((token) => (
                  <TokenRow
                    key={token.id}
                    token={token}
                    disabled={pending}
                    onRevoke={setRevoking}
                  />
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={4}
                    className="py-8 text-center text-text-secondary"
                  >
                    {w('暂无 API Token')}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        {revoking && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-border-button p-3 text-sm">
            <span className="flex-1">
              {w('撤销 {{v0}} 后，使用该 Token 的调用将立即失效。', {
                v0: revoking.name,
              })}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={cancelRevoke}
              disabled={pending}
            >
              {w('取消')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={revoke}
              disabled={pending}
            >
              {w('确认撤销')}
            </Button>
          </div>
        )}
        <div className="grid gap-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{w('外部调用示例')}</h3>
            <Button variant="ghost" size="sm" onClick={copyExample}>
              <Copy className="size-4" /> {w('复制示例')}
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-md bg-bg-card p-3 text-xs text-text-secondary">
            {sample}
          </pre>
        </div>
      </DialogContent>
    </Dialog>
  );
}
