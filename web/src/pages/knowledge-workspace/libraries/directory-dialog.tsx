import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Folder } from 'lucide-react';
import { FormEvent, useState } from 'react';

export type DirectoryAction =
  | { kind: 'group'; path: string; name: string }
  | { kind: 'document'; id: string; name: string; path: string };

export function DirectoryDialog({
  action,
  paths,
  onSave,
  onClose,
}: {
  action: DirectoryAction;
  paths: string[];
  onSave: (name: string, path: string) => Promise<void>;
  onClose: () => void;
}) {
  const isGroup = action.kind === 'group';
  const originalParent = isGroup
    ? action.path.split('/').slice(0, -1).join('/')
    : action.path;
  const [name, setName] = useState(action.name);
  const [path, setPath] = useState(originalParent);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const options = paths.filter(
    (option) =>
      !isGroup ||
      (option !== action.path && !option.startsWith(action.path + '/')),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      await onSave(name.trim(), path);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : w('更新失败，请重试。'),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isGroup ? w('编辑分组') : w('移动文档')}</DialogTitle>
          <DialogDescription>
            {isGroup
              ? w('修改分组名称或所在目录，子项会一起移动。')
              : action.name}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          {isGroup && (
            <label className="block space-y-2 text-sm font-medium">
              <span>{w('分组名称')}</span>
              <Input
                aria-label={w('分组名称')}
                value={name}
                maxLength={255}
                required
                onChange={(event) => setName(event.target.value)}
              />
            </label>
          )}
          <label className="block space-y-2 text-sm font-medium">
            <span className="flex items-center gap-1.5">
              <Folder className="size-4" />
              {' ' + w('目标目录') + ' '}
            </span>
            <select
              aria-label={w('目标目录')}
              className="h-10 w-full rounded-md border border-border-button bg-bg-base px-3 text-sm"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            >
              <option value="">{w('知识库根目录')}</option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="text-sm text-state-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              {w('取消') + ' '}
            </Button>
            <Button
              type="submit"
              variant="accent"
              className="dark:text-bg-base"
              loading={pending}
              disabled={
                !name.trim() ||
                (name.trim() === action.name && path === originalParent)
              }
            >
              {w('确定') + ' '}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
