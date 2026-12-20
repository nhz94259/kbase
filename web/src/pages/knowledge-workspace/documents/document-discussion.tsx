import { w } from '@/locales/workspace-language';
import { Button } from '@/components/ui/button';
import message from '@/components/ui/message';
import LexicalEditor from '@/lib/editor/lexical-editor';
import { cn } from '@/lib/utils';
import {
  deleteWorkspaceComment,
  documentRequestError,
  likeWorkspaceDocument,
  postWorkspaceComment,
  readWorkspaceDiscussion,
} from '@/services/knowledge-workspace-document-service';
import { useMutation, useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  Clock3,
  Maximize2,
  Minimize2,
  MessageCircle,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { type RefObject, useState } from 'react';
import { DocumentEditToolbar } from './document-edit-toolbar';
import { MarkdownBody } from './markdown-document';
import { canEdit, type Library, useWorkspace } from '../shared/model';

const DiscussionKeys = {
  page: (userId: string, library: Library, documentId: string, page: number) =>
    [
      'workspace-discussion',
      userId,
      library.teamId,
      library.id,
      documentId,
      page,
    ] as const,
};

export function DocumentDiscussion({
  library,
  documentId,
  userId,
  updated,
  commentsRef,
}: {
  library: Library;
  documentId: string;
  userId: string;
  updated: string;
  commentsRef: RefObject<HTMLDivElement>;
}) {
  const user = useWorkspace((state) => state.user);
  const [content, setContent] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const editable = canEdit(library);
  const discussion = useQuery({
    queryKey: DiscussionKeys.page(userId, library, documentId, page),
    queryFn: () =>
      readWorkspaceDiscussion(library.teamId, library.id, documentId, page),
    gcTime: 0,
    refetchInterval: 10000,
  });
  const like = useMutation({
    mutationFn: (liked: boolean) =>
      likeWorkspaceDocument(library.teamId, library.id, documentId, liked),
    onSuccess: () => discussion.refetch(),
    onError: (error) => message.error(documentRequestError(error)),
  });
  const post = useMutation({
    mutationFn: () =>
      postWorkspaceComment(library.teamId, library.id, documentId, content),
    onSuccess: async () => {
      setContent('');
      setPage(1);
      await discussion.refetch();
    },
    onError: (error) => message.error(documentRequestError(error)),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      deleteWorkspaceComment(library.teamId, library.id, documentId, id),
    onSuccess: async () => {
      if (discussion.data?.comments.length === 1 && page > 1) setPage(page - 1);
      await discussion.refetch();
    },
    onError: (error) => message.error(documentRequestError(error)),
  });
  const data = discussion.data;
  const updatedAt = dayjs(updated);
  const dateLabel =
    updatedAt.isValid() && updatedAt.year() === dayjs().year()
      ? updatedAt.format('MM-DD HH:mm')
      : updated;
  const likeDisabled = !editable || !data || like.isPending;
  function toggleLike() {
    if (!likeDisabled) like.mutate(!data?.liked);
  }
  function jumpToComments() {
    commentsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  return (
    <>
      <div
        className="fixed bottom-7 right-5 z-20 flex flex-col items-center gap-3 sm:bottom-10 sm:right-7"
        role="group"
        aria-label={w('文档互动')}
      >
        <Button
          variant="outline"
          size="icon-lg"
          title={data?.liked ? w('取消点赞') : w('点赞')}
          aria-label={w('点赞')}
          aria-pressed={data?.liked ?? false}
          disabled={likeDisabled}
          className={cn(
            'relative size-11 rounded-full border-border-button bg-bg-base text-text-secondary shadow-sm hover:bg-bg-card sm:size-12',
            data?.liked &&
              'border-accent-primary/40 bg-accent-primary/10 text-accent-primary',
          )}
          onClick={toggleLike}
        >
          <ThumbsUp className="size-5" />
          {!!data?.like_count && (
            <span
              className="absolute -right-1 -top-1 min-w-4 rounded-full border border-border-button bg-bg-base px-1 text-[10px] leading-4 tabular-nums"
              aria-hidden
            >
              {data.like_count > 99 ? '99+' : data.like_count}
            </span>
          )}
        </Button>
        <Button
          variant="outline"
          size="icon-lg"
          className="relative size-11 rounded-full border-border-button bg-bg-base text-text-secondary shadow-sm hover:bg-bg-card sm:size-12"
          title={w('文档评论')}
          aria-label={w('文档评论')}
          onClick={jumpToComments}
        >
          <MessageCircle className="size-5" />
          {!!data?.comment_count && (
            <span
              className="absolute -right-1 -top-1 min-w-4 rounded-full border border-border-button bg-bg-base px-1 text-[10px] leading-4 tabular-nums"
              aria-hidden
            >
              {data.comment_count > 99 ? '99+' : data.comment_count}
            </span>
          )}
        </Button>
      </div>
      <div className="flex flex-col items-center pt-16 pb-20 sm:pt-20 sm:pb-24">
        <Button
          variant="ghost"
          size="icon-lg"
          aria-label={w('正文末尾点赞')}
          aria-pressed={data?.liked ?? false}
          disabled={likeDisabled}
          className="k-document-like size-14 rounded-full"
          onClick={toggleLike}
        >
          <ThumbsUp className="size-8" strokeWidth={1.25} />
        </Button>
        <span className="mt-2 text-sm text-text-secondary">
          {data?.like_count
            ? w('{{v0}} 人点赞', { v0: data.like_count })
            : w('若有收获，就点个赞吧')}
        </span>
      </div>
      <div
        ref={commentsRef}
        className="scroll-mt-20 pt-3"
        aria-label={w('文档评论区')}
      >
        <div className="mb-12 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
          <span className="flex items-center gap-1.5">
            <Clock3 className="size-4" />{' '}
            <time title={updated}>{dateLabel}</time>
          </span>
          <span
            className="flex items-center gap-1.5"
            aria-label={w('{{v0}} 人点赞', { v0: data?.like_count ?? 0 })}
          >
            <ThumbsUp className="size-4" /> {data?.like_count ?? 0}
          </span>
          <span
            className="flex items-center gap-1.5"
            aria-label={w('{{v0}} 条评论', { v0: data?.comment_count ?? 0 })}
          >
            <MessageCircle className="size-4" /> {data?.comment_count ?? 0}
          </span>
        </div>
        {editable && (
          <form
            className="flex min-w-0 items-start gap-3 sm:gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (content.trim() && content.length <= 2000 && !post.isPending)
                post.mutate();
            }}
          >
            <span className="mt-1 flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-sm font-medium text-accent-primary">
              {(user?.nickname || user?.account || w('用')).slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <div
                className={cn(
                  'k-comment-editor relative overflow-hidden rounded-lg border border-border-button bg-bg-base',
                  expanded && 'k-comment-expanded',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="absolute right-1.5 top-1.5 z-10"
                  title={expanded ? w('缩小评论编辑器') : w('展开评论编辑器')}
                  aria-label={
                    expanded ? w('缩小评论编辑器') : w('展开评论编辑器')
                  }
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded ? (
                    <Minimize2 className="size-4" />
                  ) : (
                    <Maximize2 className="size-4" />
                  )}
                </Button>
                <LexicalEditor
                  content={content}
                  onChange={setContent}
                  readOnly={post.isPending}
                  placeholder={w('写下你的评论…')}
                  editorLabel={w('评论内容')}
                  toolbarPosition="bottom"
                  toolbar={
                    <DocumentEditToolbar compact disabled={post.isPending} />
                  }
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="submit"
                  variant="accent"
                  className="dark:text-bg-base"
                  size="sm"
                  disabled={!content.trim() || content.length > 2000}
                  loading={post.isPending}
                >
                  {w('回复') + ' '}
                </Button>
                {!!content.length && (
                  <span
                    className={cn(
                      'text-xs tabular-nums text-text-secondary',
                      content.length > 2000 && 'text-state-error',
                    )}
                  >
                    {content.length} / 2000
                  </span>
                )}
              </div>
            </div>
          </form>
        )}
        <div className="mt-8">
          {discussion.isPending ? (
            <p className="py-5 text-sm text-text-secondary">
              {w('正在读取评论…')}
            </p>
          ) : discussion.isError ? (
            <div className="space-y-3">
              <p role="alert" className="break-words text-sm text-state-error">
                {documentRequestError(discussion.error)}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void discussion.refetch()}
              >
                {w('重试') + ' '}
              </Button>
            </div>
          ) : !data?.comments.length ? (
            <p className="py-5 text-center text-sm text-text-secondary">
              {w('暂无评论') + ' '}
            </p>
          ) : (
            data.comments.map((comment) => (
              <article
                key={comment.id}
                className="flex min-w-0 items-start gap-3 border-t border-border-button py-5 sm:gap-4"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-primary/10 text-sm font-medium text-accent-primary">
                  {comment.author.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span
                        className="block truncate text-sm font-medium"
                        title={comment.author}
                      >
                        {comment.author}
                      </span>
                      <time className="text-xs text-text-secondary">
                        {dayjs(comment.created_at).format('YYYY-MM-DD HH:mm')}
                      </time>
                    </div>
                    {comment.can_delete && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={w('删除评论')}
                        title={w('删除评论')}
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm(w('确定删除这条评论吗？')))
                            remove.mutate(comment.id);
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    )}
                  </div>
                  <div className="k-comment-body mt-2">
                    <MarkdownBody content={comment.content} />
                  </div>
                </div>
              </article>
            ))
          )}
          {!!data && data.comment_count > 50 && (
            <div className="flex items-center justify-between gap-2 py-3">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                {w('上一页') + ' '}
              </Button>
              <span className="text-xs text-text-secondary">
                {page} / {Math.ceil(data.comment_count / 50)}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page * 50 >= data.comment_count}
                onClick={() => setPage(page + 1)}
              >
                {w('下一页') + ' '}
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
