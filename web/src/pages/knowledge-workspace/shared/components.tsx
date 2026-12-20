import { w } from '@/locales/workspace-language';
import { TruncatedText } from '@/components/truncated-text';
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
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Search,
  type LucideIcon,
} from 'lucide-react';
import { FormEvent, type ReactNode, useState } from 'react';

export function PageHeading({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-text-primary break-words">
          {title}
        </h1>
        <p className="mt-1.5 text-sm leading-5 text-text-secondary break-words">
          {description}
        </p>
      </div>
      {action}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 px-5 py-14 text-center">
      <span className="flex size-12 items-center justify-center rounded-3xl bg-bg-card text-text-secondary">
        <Icon className="size-6" strokeWidth={1.6} />
      </span>
      <h3 className="font-medium">{title}</h3>
      <p className="text-sm text-text-secondary">{description}</p>
      {action}
    </div>
  );
}

export function SearchInput({
  placeholder,
  value,
  onChange,
}: {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    onChange(event.target.value);
  }
  return (
    <Input
      aria-label={placeholder}
      className="h-9"
      rootClassName="w-full sm:w-64"
      prefix={<Search className="size-4 text-text-secondary" />}
      placeholder={placeholder}
      value={value}
      onChange={handleChange}
    />
  );
}

export function FileName({ name }: { name: string }) {
  const extension = name.split('.').pop()?.toLowerCase() || '';
  const Icon = /^(jpg|jpeg|png|webp|gif|bmp|svg)$/.test(extension)
    ? FileImage
    : /^(xlsx?|csv)$/.test(extension)
      ? FileSpreadsheet
      : /^(pdf|docx?|md|txt)$/.test(extension)
        ? FileText
        : File;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className={cn(
          'shrink-0 rounded-xl bg-bg-card p-2',
          Icon === FileImage ? 'text-accent-primary' : 'text-text-secondary',
        )}
      >
        <Icon className="size-5" />
      </span>
      <div className="min-w-0">
        <TruncatedText className="truncate font-medium" tooltip={name}>
          {name}
        </TruncatedText>
        <span className="text-xs uppercase text-text-secondary">
          {extension || w('文件')}
        </span>
      </div>
    </div>
  );
}

export function EntityDialog({
  title,
  description,
  nameLabel,
  onClose,
  onCreate,
  showDescription = true,
}: {
  title: string;
  description: string;
  nameLabel: string;
  onClose: () => void;
  onCreate: (name: string, description: string) => Promise<void>;
  showDescription?: boolean;
}) {
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  function handleNameChange(event: React.ChangeEvent<HTMLInputElement>) {
    setName(event.target.value);
  }
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || pending) return;
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      await onCreate(name.trim(), String(form.get('description') ?? '').trim());
    } catch (error) {
      setError(
        error instanceof Error ? error.message : w('创建失败，请重试。'),
      );
    } finally {
      setPending(false);
    }
  }
  function handleOpenChange(open: boolean) {
    if (!open && !pending) onClose();
  }
  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-5">
          <label className="block space-y-2 text-sm font-medium">
            <span>
              {nameLabel} <span className="text-state-error">*</span>
            </span>
            <Input
              name="name"
              value={name}
              onChange={handleNameChange}
              required
              maxLength={80}
              placeholder={w('请输入{{v0}}', { v0: nameLabel })}
              className="h-10"
              autoFocus
            />
          </label>
          {showDescription && (
            <label className="block space-y-2 text-sm font-medium">
              <span>{w('描述（选填）')}</span>
              <Textarea
                name="description"
                rows={3}
                maxLength={300}
                placeholder={w('简要说明用途')}
              />
            </label>
          )}
          {error && (
            <p role="alert" className="break-words text-sm text-state-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              disabled={pending}
              variant="outline"
              onClick={onClose}
            >
              {w('取消') + ' '}
            </Button>
            <Button
              type="submit"
              variant="accent"
              className="dark:text-bg-base"
              disabled={!name.trim()}
              loading={pending}
            >
              {w('创建') + ' '}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
