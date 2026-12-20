import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import message from '@/components/ui/message';
import { Link2, LockKeyhole } from 'lucide-react';
import type { Library } from './model';

export function WorkspaceShareDialog({
  library,
  documentId,
  title,
  onClose,
}: {
  library: Library;
  documentId?: string;
  title: string;
  onClose: () => void;
}) {
  const url = new URL('/knowledge-workspace', window.location.origin);
  url.searchParams.set('view', 'documents');
  url.searchParams.set('library', library.id);
  if (documentId) url.searchParams.set('document', documentId);
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url.href);
      message.success(w('链接已复制'));
    } catch {
      message.error(w('复制失败，请选择下方链接手动复制。'));
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="break-words pr-5">
            {w(documentId ? '分享文档' : '分享知识库')}
          </DialogTitle>
          <DialogDescription className="break-words">{title}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3 rounded-md border border-border-button px-3 py-3">
          <LockKeyhole className="size-5 shrink-0 text-text-secondary" />
          <div className="min-w-0">
            <p className="text-sm font-medium">{w('仅有访问权限的成员')}</p>
            <p className="mt-1 text-xs text-text-secondary">
              {w('成员使用链接访问时，仍需登录并通过知识库权限校验。') + ' '}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            aria-label={w('分享链接')}
            readOnly
            value={url.href}
            onFocus={(e) => e.currentTarget.select()}
            rootClassName="min-w-0 flex-1"
          />
          <Button variant="accent" onClick={copyLink}>
            <Link2 />
            {' ' + w('复制链接') + ' '}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
