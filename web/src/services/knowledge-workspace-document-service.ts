import { IChunkImageRef } from '@/interfaces/database/dataset';
import { IDocumentInfo } from '@/interfaces/database/document';
import type {
  WorkspaceIndexTaskPage,
  IndexTaskState,
} from '@/interfaces/database/knowledge-workspace-index-task';
import { w } from '@/locales/workspace-language';
import api from '@/utils/api';
import request from '@/utils/next-request';
import { isAxiosError } from 'axios';

interface ApiResult<T> {
  code: number;
  message?: string;
  data?: T;
}

export interface DocumentSummary {
  total: number;
  indexed: number;
  active: number;
  failed: number;
  images: number;
}

interface DocumentPage {
  docs: IDocumentInfo[];
  groups: string[];
  directory_paths: string[];
  directory_order: Record<string, number>;
  total: number;
  has_active_tasks: boolean;
  summary: DocumentSummary;
}

interface ListOptions {
  page?: number;
  page_size?: number;
  keywords?: string;
  id?: string;
  ids?: string[];
}

export interface DocumentChunk {
  content: string;
  chunk_id: string;
  page?: number;
  image_id?: string;
  image_refs?: IChunkImageRef[];
  positions?: number[][];
}

function teamConfig(teamId: string) {
  return {
    headers: { 'X-Knowledge-Workspace-Team': teamId },
    skipGlobalErrorNotification: true,
  };
}

function unwrap<T>(response: ApiResult<T>, fallback: string): T {
  if (response.code !== 0 || response.data == null) {
    throw new Error(response.message || fallback);
  }
  return response.data;
}

export function documentRequestError(error: unknown): string {
  if (isAxiosError<ApiResult<unknown>>(error)) {
    return w(
      error.response?.data?.message || error.message || '请求失败，请重试。',
    );
  }
  return w(error instanceof Error ? error.message : '请求失败，请重试。');
}

export async function listWorkspaceDocuments(
  teamId: string,
  libraryId: string,
  params: ListOptions,
) {
  const response = await request.get<ApiResult<DocumentPage>>(
    api.getDocumentList(libraryId),
    { ...teamConfig(teamId), params },
  );
  return unwrap(response.data, '无法获取文档列表。');
}

export async function uploadWorkspaceDocument(
  teamId: string,
  libraryId: string,
  file: File,
  parentPath: string,
  onProgress: (progress: number) => void,
  replaceExisting = false,
) {
  const body = new FormData();
  body.append('file', file, file.name);
  if (replaceExisting) body.append('replace_existing', 'true');
  if (parentPath) {
    body.append('parent_path', parentPath);
  }
  // One multipart file per request gives each queue row its own outcome and
  // permits a failed file to be retried without replacing successful siblings.
  const response = await request.post<ApiResult<Array<{ id: string }>>>(
    api.documentUpload(libraryId),
    body,
    {
      ...teamConfig(teamId),
      onUploadProgress: ({ loaded, total }) => {
        if (total && total > 0) onProgress(loaded / total);
      },
    },
  );
  const [document] = unwrap(response.data, '文件上传失败。');
  if (!document?.id) {
    throw new Error('服务器未返回已上传的文档编号。');
  }
  return document.id;
}

export async function startWorkspaceIngestion(
  teamId: string,
  libraryId: string,
  documentId: string,
) {
  const response = await request.post<ApiResult<{ success_count: number }>>(
    `${api.documentUpload(libraryId)}/parse`,
    { document_ids: [documentId] },
    teamConfig(teamId),
  );
  const result = unwrap(response.data, '无法提交解析任务。');
  if (result.success_count !== 1) {
    throw new Error('文档已上传，但解析任务未成功创建。');
  }
}

export interface WorkspaceIndexingStatus {
  total: number;
  queued: number;
  running: number;
  retrying: number;
  failed: number;
  indexed: number;
  oldest_wait_seconds: number;
}

export async function getWorkspaceIndexingStatus(
  teamId: string,
  libraryId: string,
) {
  const response = await request.get<ApiResult<WorkspaceIndexingStatus>>(
    `/api/v1/datasets/${encodeURIComponent(libraryId)}/indexing`,
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法获取向量化队列。');
}

export async function listWorkspaceIndexTasks(
  teamId: string,
  params: {
    page: number;
    page_size: number;
    library_id?: string;
    state?: IndexTaskState;
    keywords?: string;
  },
) {
  const response = await request.get<ApiResult<WorkspaceIndexTaskPage>>(
    `/api/v1/knowledge-workspace/teams/${encodeURIComponent(teamId)}/indexing`,
    { ...teamConfig(teamId), params },
  );
  return unwrap(response.data, '无法加载索引任务。');
}

export async function reindexWorkspaceLibrary(
  teamId: string,
  libraryId: string,
) {
  const response = await request.post<ApiResult<{ scheduled_count: number }>>(
    `${api.documentUpload(libraryId)}/reindex`,
    {},
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法提交重建索引任务。');
}

export async function listWorkspaceDocumentChunks(
  teamId: string,
  libraryId: string,
  documentId: string,
  page = 1,
  pageSize = 30,
) {
  const response = await request.get<
    ApiResult<{ chunks: DocumentChunk[]; total: number }>
  >(api.chunkList(libraryId, documentId), {
    ...teamConfig(teamId),
    params: { page, page_size: pageSize },
  });
  return unwrap(response.data, '无法加载文档片段。');
}

export async function downloadWorkspaceDocument(
  teamId: string,
  libraryId: string,
  documentId: string,
) {
  const response = await request.get<Blob>(
    api.getDatasetDocumentFileDownload(libraryId, documentId),
    { ...teamConfig(teamId), responseType: 'blob' },
  );
  return response.data;
}

export function workspaceImageUrl(imageId: string) {
  return `/api/v1/knowledge-workspace/images/${encodeURIComponent(imageId)}`;
}

export interface WorkspaceMarkdown {
  title: string;
  content: string;
  revision: number;
}

export async function createWorkspaceGroup(
  teamId: string,
  libraryId: string,
  name: string,
  parentPath: string,
) {
  const response = await request.post<ApiResult<{ path: string }>>(
    `/api/v1/datasets/${encodeURIComponent(libraryId)}/groups`,
    { name, parent_path: parentPath },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法创建分组。');
}

export async function updateWorkspaceGroup(
  teamId: string,
  libraryId: string,
  path: string,
  name: string,
  parentPath: string,
) {
  const response = await request.patch<ApiResult<{ path: string }>>(
    `/api/v1/datasets/${encodeURIComponent(libraryId)}/groups`,
    { path, name, parent_path: parentPath },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法更新分组。');
}

export async function moveWorkspaceDocument(
  teamId: string,
  libraryId: string,
  documentId: string,
  parentPath: string,
) {
  const response = await request.patch<ApiResult<IDocumentInfo>>(
    `/api/v1/datasets/${encodeURIComponent(libraryId)}/documents/${encodeURIComponent(documentId)}/location`,
    { parent_path: parentPath },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法移动文档。');
}

function markdownPath(libraryId: string, documentId?: string) {
  return `/api/v1/datasets/${encodeURIComponent(libraryId)}/documents${documentId ? `/${encodeURIComponent(documentId)}` : ''}/markdown`;
}

export async function createWorkspaceMarkdown(
  teamId: string,
  libraryId: string,
  title: string,
  parentPath: string,
) {
  const response = await request.post<ApiResult<IDocumentInfo>>(
    markdownPath(libraryId),
    { title, parent_path: parentPath },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法创建文档。');
}

export async function readWorkspaceMarkdown(
  teamId: string,
  libraryId: string,
  documentId: string,
) {
  const response = await request.get<ApiResult<WorkspaceMarkdown>>(
    markdownPath(libraryId, documentId),
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法读取正文。');
}

export async function saveWorkspaceMarkdown(
  teamId: string,
  libraryId: string,
  documentId: string,
  markdown: WorkspaceMarkdown,
) {
  const response = await request.put<ApiResult<IDocumentInfo>>(
    markdownPath(libraryId, documentId),
    markdown,
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法保存文档。');
}

export async function moveWorkspaceDirectoryNode(
  teamId: string,
  libraryId: string,
  move: { nodeId: string; parentPath: string; orderedIds: string[] },
) {
  const response = await request.patch<ApiResult<{ node_id: string }>>(
    `/api/v1/datasets/${encodeURIComponent(libraryId)}/directory/move`,
    {
      node_id: move.nodeId,
      parent_path: move.parentPath,
      ordered_ids: move.orderedIds,
    },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法移动目录节点。');
}

export interface WorkspaceComment {
  id: string;
  user_id: string;
  author: string;
  content: string;
  created_at: string;
  can_delete: boolean;
}

export interface WorkspaceDiscussion {
  comments: WorkspaceComment[];
  comment_count: number;
  like_count: number;
  liked: boolean;
}

function discussionPath(libraryId: string, documentId: string) {
  return `${api.documentUpload(libraryId)}/${encodeURIComponent(documentId)}`;
}

export async function readWorkspaceDiscussion(
  teamId: string,
  libraryId: string,
  documentId: string,
  page = 1,
) {
  const response = await request.get<ApiResult<WorkspaceDiscussion>>(
    `${discussionPath(libraryId, documentId)}/discussion`,
    { ...teamConfig(teamId), params: { page } },
  );
  return unwrap(response.data, '无法获取文档讨论。');
}

export async function postWorkspaceComment(
  teamId: string,
  libraryId: string,
  documentId: string,
  content: string,
) {
  const response = await request.post<ApiResult<{ id: string }>>(
    `${discussionPath(libraryId, documentId)}/comments`,
    { content },
    teamConfig(teamId),
  );
  return unwrap(response.data, '评论发送失败。');
}

export async function deleteWorkspaceComment(
  teamId: string,
  libraryId: string,
  documentId: string,
  commentId: string,
) {
  const response = await request.delete<ApiResult<{ deleted: boolean }>>(
    `${discussionPath(libraryId, documentId)}/comments/${encodeURIComponent(commentId)}`,
    teamConfig(teamId),
  );
  return unwrap(response.data, '评论删除失败。');
}

export async function likeWorkspaceDocument(
  teamId: string,
  libraryId: string,
  documentId: string,
  liked: boolean,
) {
  const response = await request.put<ApiResult<{ liked: boolean }>>(
    `${discussionPath(libraryId, documentId)}/like`,
    { liked },
    teamConfig(teamId),
  );
  return unwrap(response.data, '点赞操作失败。');
}

export interface WorkspaceDocumentRevision {
  revision: number;
  name: string;
  size: number;
  mime_type: string;
  updated_at: string | null;
  operator_name: string | null;
  update_source: string;
  published: boolean;
  label: string;
  text_editable: boolean;
}

export interface WorkspaceDocumentHistory {
  current_revision: number;
  records: WorkspaceDocumentRevision[];
}

export interface WorkspaceDocumentRevisionDetail extends WorkspaceDocumentRevision {
  content?: string;
}

function historyPath(libraryId: string, documentId: string, revision?: number) {
  return `/api/v1/datasets/${encodeURIComponent(libraryId)}/documents/${encodeURIComponent(documentId)}/history${revision === undefined ? '' : `/${revision}`}`;
}

export async function listDocumentHistory(
  teamId: string,
  libraryId: string,
  documentId: string,
) {
  const response = await request.get<ApiResult<WorkspaceDocumentHistory>>(
    historyPath(libraryId, documentId),
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法加载历史记录');
}

export async function readDocumentRevision(
  teamId: string,
  libraryId: string,
  documentId: string,
  revision: number,
) {
  const response = await request.get<
    ApiResult<WorkspaceDocumentRevisionDetail>
  >(historyPath(libraryId, documentId, revision), teamConfig(teamId));
  return unwrap(response.data, '无法读取历史版本');
}

export async function downloadDocumentRevision(
  teamId: string,
  libraryId: string,
  documentId: string,
  revision: number,
) {
  const response = await request.get<Blob>(
    historyPath(libraryId, documentId, revision) + '/download',
    { ...teamConfig(teamId), responseType: 'blob' },
  );
  return response.data;
}

export async function labelDocumentRevision(
  teamId: string,
  libraryId: string,
  documentId: string,
  revision: number,
  label: string,
) {
  const response = await request.patch<ApiResult<WorkspaceDocumentRevision>>(
    historyPath(libraryId, documentId, revision),
    { label },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法保存版本');
}

export async function restoreDocumentRevision(
  teamId: string,
  libraryId: string,
  documentId: string,
  revision: number,
  currentRevision: number,
) {
  const response = await request.post<ApiResult<IDocumentInfo>>(
    historyPath(libraryId, documentId, revision) + '/restore',
    { current_revision: currentRevision },
    teamConfig(teamId),
  );
  return unwrap(response.data, '无法恢复历史记录');
}
