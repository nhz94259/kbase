import { w } from '@/locales/workspace-language';
import { LoaderCircle, SearchX } from 'lucide-react';
import type { ReactNode } from 'react';
import dayjs from 'dayjs';
import { Badge } from '@/components/ui/badge';

export const ControlClass =
  'h-9 min-w-0 rounded-md border border-border-button bg-bg-base px-3 text-sm text-text-primary';

export function FeatureHeading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">{w(title)}</h2>
        {description && (
          <p className="mt-1 text-sm text-text-secondary">{w(description)}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}
export function FeatureEmpty({
  message,
  loading = false,
  action,
}: {
  message: string;
  loading?: boolean;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border-button px-5 text-center">
      {loading ? (
        <LoaderCircle className="size-7 animate-spin text-text-secondary" />
      ) : (
        <SearchX className="size-8 stroke-[1.4] text-text-secondary" />
      )}
      <p className="max-w-md text-sm text-text-secondary">
        {w(loading ? '加载中' : message)}
      </p>
      {action}
    </div>
  );
}
export function FeatureError({ message }: { message?: string }) {
  return message ? (
    <p
      role="alert"
      className="rounded-md border border-state-error/30 bg-state-error/5 px-3 py-2 text-sm text-state-error"
    >
      {message}
    </p>
  ) : null;
}
export function timestamp(value: unknown) {
  if (typeof value !== 'string' || !value) return '—';
  const date = dayjs(value);
  return date.isValid() ? date.format('YYYY-MM-DD HH:mm') : value;
}
export function RunStatus({ status }: { status?: string }) {
  const label =
    status === 'completed'
      ? '已完成'
      : status === 'running'
        ? '运行中'
        : status === 'failed'
          ? '失败'
          : '未运行';
  return (
    <Badge
      variant="outline"
      className={
        status === 'completed'
          ? 'border-accent-primary/25 bg-accent-primary/10 text-accent-primary'
          : status === 'failed'
            ? 'border-state-error/30 text-state-error'
            : 'text-text-secondary'
      }
    >
      {w(label)}
    </Badge>
  );
}
