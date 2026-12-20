import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import LexicalEditor from '@/lib/editor/lexical-editor';
import {
  collaboratorColor,
  resolveSelection,
} from '@/lib/editor/plugins/collaborator-cursors';
import {
  documentRequestError,
  type WorkspaceMarkdown,
} from '@/services/knowledge-workspace-document-service';
import {
  Code2,
  Eye,
  Pencil,
  Save,
  Users,
  CloudOff,
  CheckCircle2,
  RefreshCw,
  ChevronRight,
  Copy,
} from 'lucide-react';
import {
  Children,
  isValidElement,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils';
import message from '@/components/ui/message';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Library } from '../shared/model';
import { DocumentEditToolbar } from './document-edit-toolbar';
import { useDocumentCollaboration } from './collaboration';

function MarkdownCodeBlock({ children }: { children?: ReactNode }) {
  const code = Children.toArray(children)[0];
  const element = isValidElement<{ className?: string; children?: ReactNode }>(
    code,
  )
    ? code
    : undefined;
  const source = String(element?.props.children ?? '').replace(/\n$/, '');
  const language =
    element?.props.className?.match(/language-([^\s]+)/)?.[1] || 'Plain Text';
  const [expanded, setExpanded] = useState(true);
  async function copy() {
    try {
      await navigator.clipboard.writeText(source);
      message.success(w('代码已复制'));
    } catch {
      message.error(w('复制失败，请选择代码手动复制。'));
    }
  }
  return (
    <div className="k-code-block my-5 min-w-0 overflow-hidden rounded-lg border border-border-button">
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border-button bg-bg-card px-3 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={expanded ? w('折叠代码') : w('展开代码')}
          title={expanded ? w('折叠代码') : w('展开代码')}
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRight className={cn('size-4', expanded && 'rotate-90')} />
        </Button>
        <div className="flex min-w-0 items-center gap-3 text-xs text-text-secondary">
          <span className="truncate">{language}</span>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-xs"
            onClick={copy}
          >
            <Copy />
            {' ' + w('复制代码') + ' '}
          </Button>
        </div>
      </div>
      {expanded && (
        <pre className="k-numbered-code">
          <code>
            {source.split('\n').map((line, index) => (
              <span className="k-code-line" key={index}>
                <span aria-hidden className="k-code-number">
                  {index + 1}
                </span>
                <span>{line || ' '}</span>
              </span>
            ))}
          </code>
        </pre>
      )}
    </div>
  );
}

export function MarkdownBody({ content }: { content: string }) {
  return (
    <div className="k-document-markdown w-full min-w-0 break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        disallowedElements={['img']}
        components={{ pre: MarkdownCodeBlock }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function MarkdownDocumentEditor({
  library,
  documentId,
  initial,
  plainText = false,
  fixedTitle = false,
  onDirtyChange,
  onSaved,
  onCancel,
}: {
  library: Library;
  documentId: string;
  initial: WorkspaceMarkdown;
  plainText?: boolean;
  fixedTitle?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const collaboration = useDocumentCollaboration(library, documentId, initial);
  const {
    title,
    content: body,
    published,
    status,
    ready,
    unconfirmed,
    members,
    selections,
    setSelection,
  } = collaboration;
  const [mode, setMode] = useState<'rich' | 'source' | 'preview'>(
    plainText ? 'source' : 'rich',
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dirty =
    title !== published.title || body !== published.content || unconfirmed > 0;
  const unsynced = unconfirmed > 0;
  const readOnly = pending || !ready || status === 'blocked';

  function changeMode(nextMode: typeof mode) {
    setSelection(null);
    setMode(nextMode);
  }

  function handleSourceSelection(
    event: React.SyntheticEvent<HTMLTextAreaElement>,
  ) {
    const field = event.currentTarget;
    setSelection({ anchor: field.selectionStart, focus: field.selectionEnd });
  }

  useEffect(() => {
    onDirtyChange(unsynced);
    return () => onDirtyChange(false);
  }, [unsynced, onDirtyChange]);

  useEffect(() => {
    if (!unsynced) return;
    function protectDraft(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', protectDraft);
    return () => window.removeEventListener('beforeunload', protectDraft);
  }, [unsynced]);

  async function save() {
    if (!title.trim() || pending || status !== 'connected' || unconfirmed > 0)
      return;
    setPending(true);
    setError('');
    try {
      await collaboration.publish();
      onDirtyChange(false);
      onSaved();
    } catch (cause) {
      setError(documentRequestError(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="min-w-0">
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-border-button bg-bg-base px-4 py-2.5 sm:px-6">
        <div className="flex flex-wrap items-center gap-1.5">
          {!plainText && (
            <Button
              size="sm"
              variant={mode === 'rich' ? 'outline' : 'ghost'}
              aria-pressed={mode === 'rich'}
              onClick={() => changeMode('rich')}
            >
              <Pencil />
              {' ' + w('编辑') + ' '}
            </Button>
          )}
          <Button
            size="sm"
            variant={mode === 'source' ? 'outline' : 'ghost'}
            aria-pressed={mode === 'source'}
            onClick={() => changeMode('source')}
          >
            <Code2 /> {plainText ? w('文本编辑') : 'Markdown'}
          </Button>
          <Button
            size="sm"
            variant={mode === 'preview' ? 'outline' : 'ghost'}
            aria-pressed={mode === 'preview'}
            onClick={() => changeMode('preview')}
          >
            <Eye />
            {' ' + w('预览') + ' '}
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-2 text-xs text-text-secondary"
            aria-label={w('协同状态')}
          >
            {status === 'connected' ? (
              <>
                <CheckCircle2 className="size-3.5 text-state-success" />
                <span>
                  {unconfirmed
                    ? w('同步中…')
                    : dirty
                      ? w('草稿已同步')
                      : w('已保存')}
                </span>
              </>
            ) : status === 'connecting' ? (
              <span>{w('连接协同服务…')}</span>
            ) : (
              <>
                <CloudOff className="size-3.5" />
                <span>{w('协同连接断开')}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={w('重新连接')}
                  aria-label={w('重新连接协同服务')}
                  onClick={collaboration.retry}
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </>
            )}
          </div>
          {members.length > 0 && (
            <div
              className="flex items-center gap-1.5 text-xs text-text-secondary"
              title={members.map((member) => member.name).join('、')}
              aria-label={w('{{v0}} 人协同编辑', { v0: members.length })}
            >
              <Users className="size-4" />
              <div className="flex -space-x-1">
                {members.slice(0, 4).map((member) => (
                  <span
                    key={member.id}
                    className="flex size-6 items-center justify-center rounded-full border border-bg-base bg-accent-primary/15 text-accent-primary"
                    title={member.name}
                  >
                    {member.name.slice(0, 1)}
                  </span>
                ))}
              </div>
              <span>
                {members.length}
                {' ' + w('人')}
              </span>
            </div>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={onCancel}
            disabled={pending}
          >
            {w('返回阅读') + ' '}
          </Button>
          <Button
            size="sm"
            variant="accent"
            className="dark:text-bg-base"
            onClick={save}
            loading={pending}
            disabled={
              !title.trim() ||
              body.length > 1_000_000 ||
              status !== 'connected' ||
              unconfirmed > 0
            }
          >
            <Save />
            {' ' + w('保存') + ' '}
          </Button>
        </div>
      </div>
      <div className="mx-auto w-full max-w-[1040px] px-5 pb-20 pt-10 sm:px-10 lg:px-16">
        <Input
          aria-label={w('文档标题')}
          placeholder={w('请输入文档标题')}
          value={title}
          maxLength={fixedTitle ? 255 : 240}
          onChange={(event) => collaboration.setTitle(event.target.value)}
          disabled={readOnly || fixedTitle}
          className="h-14 border-0 bg-bg-base px-0 text-[34px] font-semibold tracking-tight"
        />
        <div className="mt-1 mb-6 text-xs text-text-secondary">
          {fixedTitle ? w('导入文档 · 协同编辑') : w('在线文档')}
        </div>
        {(error || collaboration.error) && (
          <p role="alert" className="mb-3 break-words text-sm text-state-error">
            {w(error || collaboration.error || '')}
          </p>
        )}
        {body.length > 1_000_000 && (
          <p role="alert" className="mb-3 text-sm text-state-error">
            {w('文档正文超出 100 万字符。') + ' '}
          </p>
        )}
        {mode === 'preview' ? (
          <div className="min-h-[380px] border-t border-border-button pt-5">
            {body.trim() ? (
              plainText ? (
                <div className="whitespace-pre-wrap break-words text-base leading-7">
                  {body}
                </div>
              ) : (
                <MarkdownBody content={body} />
              )
            ) : (
              <p className="text-sm text-text-secondary">
                {w('尚未填写正文。')}
              </p>
            )}
          </div>
        ) : mode === 'source' ? (
          <div>
            {selections.map((selection) => {
              const position = resolveSelection(
                collaboration.bodyText,
                selection,
              );
              if (!position) return null;
              const line = body.slice(0, position.focus).split('\n').length;
              return (
                <span
                  key={selection.peerId}
                  className="mr-3 inline-flex max-w-full items-center gap-1.5 text-xs text-text-secondary"
                >
                  <span
                    className="size-2 rounded-full"
                    style={{
                      backgroundColor: collaboratorColor(selection.userId),
                    }}
                  />
                  <span className="truncate">
                    {selection.name} · {w('第 {{v0}} 行', { v0: line })}
                  </span>
                </span>
              );
            })}
            <Textarea
              aria-label={plainText ? w('文本正文') : w('Markdown 正文')}
              placeholder={
                plainText
                  ? w('在这里编辑文本内容…')
                  : w('在这里编写 Markdown 正文…')
              }
              value={body}
              maxLength={1_000_000}
              onChange={(event) => collaboration.setContent(event.target.value)}
              onSelect={handleSourceSelection}
              disabled={readOnly}
              className="min-h-[480px] bg-bg-base p-4 font-mono text-sm leading-7"
            />
          </div>
        ) : (
          <div className="k-rich-document min-h-[480px] border-t border-border-button">
            <LexicalEditor
              content={body}
              sharedMarkdown={ready ? collaboration.bodyText : undefined}
              remoteSelections={selections}
              onSelectionChange={setSelection}
              readOnly={readOnly}
              placeholder={w('开始编写正文…')}
              editorLabel={w('文档正文')}
              toolbar={<DocumentEditToolbar disabled={readOnly} />}
            />
          </div>
        )}
      </div>
    </section>
  );
}
