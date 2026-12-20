import { IngestionTaskStatus } from '@/constants/knowledge';
import {
  documentRequestError,
  listWorkspaceDocuments,
  startWorkspaceIngestion,
  uploadWorkspaceDocument,
} from '@/services/knowledge-workspace-document-service';
import { getAuthorization } from '@/utils/authorization-util';
import { chunk } from 'lodash';
import { create } from 'zustand';
import { canEdit, useWorkspace } from '../shared/model';

export enum ImportStatus {
  Waiting = '待导入',
  Running = '导入中',
  Success = '成功',
  Failed = '失败',
}

enum ImportPhase {
  Queued = '等待上传',
  Uploading = '上传中',
  Scheduled = '等待解析',
  Parsing = '解析与向量化',
}

export interface ImportScope {
  userId: string;
  teamId: string;
  libraryId: string;
}

export interface ImportEntry extends ImportScope {
  id: string;
  name: string;
  bytes: number;
  parentPath: string;
  file?: File;
  documentId?: string;
  status: ImportStatus;
  phase?: ImportPhase;
  progress: number;
  reason?: string;
}

interface ImportQueue {
  entries: ImportEntry[];
  enqueue: (scope: ImportScope, files: File[]) => void;
  remove: (entryId: string) => void;
  retry: (entryId: string) => void;
  start: (scope: ImportScope, replaceExisting?: boolean) => Promise<void>;
}

export function belongsToScope(
  entry: ImportEntry,
  scope: ImportScope,
): boolean {
  return (
    entry.userId === scope.userId &&
    entry.teamId === scope.teamId &&
    entry.libraryId === scope.libraryId
  );
}

function sessionCanUse(scope: ImportScope, session: string | undefined) {
  const { user, libraries } = useWorkspace.getState();
  const library = libraries.find(
    (item) => item.id === scope.libraryId && item.teamId === scope.teamId,
  );
  return (
    user?.id === scope.userId &&
    library != null &&
    canEdit(library) &&
    session === getAuthorization()
  );
}

const ActiveStatuses = new Set([
  IngestionTaskStatus.CREATED,
  IngestionTaskStatus.SCHEDULED,
  IngestionTaskStatus.RUNNING,
  IngestionTaskStatus.STOPPING,
]);

// The browser retains selected File objects until upload succeeds. Nothing
// (including queue metadata) is written to browser persistent storage.
function newEntry(scope: ImportScope, file: File): ImportEntry {
  const name = file.webkitRelativePath || file.name;
  const lastSeparator = name.lastIndexOf('/');
  return {
    ...scope,
    id: crypto.randomUUID(),
    file,
    name,
    bytes: file.size,
    parentPath: lastSeparator < 0 ? '' : name.slice(0, lastSeparator),
    status: ImportStatus.Waiting,
    progress: 0,
  };
}

export const useImportQueue = create<ImportQueue>((set, get) => ({
  entries: [],
  enqueue: (scope, files) => {
    if (!sessionCanUse(scope, getAuthorization())) return;
    set(({ entries }) => ({
      entries: [...entries, ...files.map((file) => newEntry(scope, file))],
    }));
  },
  remove: (entryId) => {
    set(({ entries }) => ({
      entries: entries.filter(
        (entry) =>
          entry.id !== entryId || entry.status === ImportStatus.Running,
      ),
    }));
  },
  retry: (entryId) => {
    const entry = get().entries.find((item) => item.id === entryId);
    if (!entry || entry.status !== ImportStatus.Failed) return;
    if (!sessionCanUse(entry, getAuthorization())) return;
    patchEntry(entryId, {
      reason: undefined,
      status: ImportStatus.Waiting,
      phase: undefined,
      progress: entry.documentId ? 30 : 0,
    });
  },
  start: async (scope, replaceExisting = false) => {
    const session = getAuthorization();
    if (!sessionCanUse(scope, session)) return;
    const waiting = get().entries.filter(
      (entry) =>
        belongsToScope(entry, scope) && entry.status === ImportStatus.Waiting,
    );
    // Claim the whole batch before awaiting any network work to prevent a
    // second click from submitting its files again.
    const batchIds = new Set(waiting.map((entry) => entry.id));
    set(({ entries }) => ({
      entries: entries.map((entry) =>
        batchIds.has(entry.id)
          ? {
              ...entry,
              status: ImportStatus.Running,
              phase: ImportPhase.Queued,
            }
          : entry,
      ),
    }));
    for (const entry of waiting) {
      await submitEntry(scope, entry, session, replaceExisting);
    }
    if (sessionCanUse(scope, session)) {
      void useWorkspace.getState().refresh();
    }
  },
}));

function patchEntry(id: string, update: Partial<ImportEntry>) {
  useImportQueue.setState(({ entries }) => ({
    entries: entries.map((entry) =>
      entry.id === id ? { ...entry, ...update } : entry,
    ),
  }));
}

function failEntry(id: string, reason: string) {
  patchEntry(id, { status: ImportStatus.Failed, reason, phase: undefined });
}

function completeEntry(id: string) {
  patchEntry(id, {
    status: ImportStatus.Success,
    phase: undefined,
    progress: 100,
    reason: undefined,
  });
}

function pendingEntries(scope: ImportScope) {
  return useImportQueue
    .getState()
    .entries.filter(
      (entry) =>
        belongsToScope(entry, scope) &&
        entry.status === ImportStatus.Running &&
        entry.phase === ImportPhase.Parsing,
    );
}

const PollingScopes = new Set<string>();
const PollIntervalMs = 2500;
const PollBatchSize = 40;

async function pollIngestion(scope: ImportScope, session: string | undefined) {
  const key = JSON.stringify([scope.userId, scope.teamId, scope.libraryId]);
  if (PollingScopes.has(key)) return;
  PollingScopes.add(key);
  try {
    const errorsByEntry = new Map<string, number>();
    const missingTaskByEntry = new Map<string, number>();
    let pending = pendingEntries(scope);
    while (pending.length) {
      if (!sessionCanUse(scope, session)) {
        for (const entry of pending) {
          failEntry(entry.id, '当前会话或团队权限已变更，请重新确认文档状态。');
        }
        return;
      }

      for (const batch of chunk(pending, PollBatchSize)) {
        if (!sessionCanUse(scope, session)) break;
        try {
          const ids = batch.map((entry) => entry.documentId!);
          const { docs } = await listWorkspaceDocuments(
            scope.teamId,
            scope.libraryId,
            { ids, page_size: ids.length },
          );
          const documents = new Map(
            docs.map((document) => [document.id, document]),
          );
          for (const entry of batch) {
            errorsByEntry.delete(entry.id);
            const document = documents.get(entry.documentId!);
            if (!document) {
              failEntry(entry.id, '无法查询此文档，可能已删除或无访问权限。');
              continue;
            }
            if (document.ingestion_status === IngestionTaskStatus.COMPLETED) {
              completeEntry(entry.id);
            } else if (
              document.ingestion_status === IngestionTaskStatus.FAILED ||
              document.ingestion_status === IngestionTaskStatus.STOPPED
            ) {
              failEntry(
                entry.id,
                document.progress_msg || '文档解析未完成，请重试。',
              );
            } else if (
              !document.ingestion_status ||
              document.ingestion_status === IngestionTaskStatus.UNSTART
            ) {
              const count = (missingTaskByEntry.get(entry.id) || 0) + 1;
              missingTaskByEntry.set(entry.id, count);
              if (count >= 8) {
                failEntry(entry.id, '未观察到活动解析任务，请重试。');
              }
            } else {
              missingTaskByEntry.delete(entry.id);
              // Transfer contributes 30% and ingestion contributes 70%.
              // Native ingestion progress ranges from 0 to 1.
              patchEntry(entry.id, {
                progress: Math.round(
                  30 + Math.max(0, Math.min(1, document.progress || 0)) * 70,
                ),
              });
            }
          }
        } catch (error) {
          // A failed status query must not block another group of files.
          // Keep each uploaded ID for a safe retry that checks native state.
          for (const entry of batch) {
            const count = (errorsByEntry.get(entry.id) || 0) + 1;
            errorsByEntry.set(entry.id, count);
            if (count >= 3) {
              failEntry(
                entry.id,
                `无法查询解析进度：${documentRequestError(error)}`,
              );
            }
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, PollIntervalMs));
      pending = pendingEntries(scope);
    }
  } finally {
    PollingScopes.delete(key);
  }
}

async function submitEntry(
  scope: ImportScope,
  entry: ImportEntry,
  session: string | undefined,
  replaceExisting: boolean,
) {
  try {
    if (!sessionCanUse(scope, session)) {
      throw new Error('当前会话或团队权限已变更，请重新登录后重试。');
    }
    let documentId = entry.documentId;
    if (!documentId) {
      if (!entry.file) throw new Error('请重新选择本地文件。');
      patchEntry(entry.id, { phase: ImportPhase.Uploading });
      documentId = await uploadWorkspaceDocument(
        scope.teamId,
        scope.libraryId,
        entry.file,
        entry.parentPath,
        (progress) =>
          patchEntry(entry.id, { progress: Math.round(progress * 30) }),
        replaceExisting,
      );
      patchEntry(entry.id, {
        documentId,
        file: undefined,
        phase: ImportPhase.Scheduled,
        progress: 30,
      });
      void pollIngestion(scope, session);
      return;
    } else {
      // An earlier request may have created or completed the parsing task
      // even when the browser failed to observe its response.
      const { docs } = await listWorkspaceDocuments(
        scope.teamId,
        scope.libraryId,
        {
          id: documentId,
        },
      );
      const document = docs[0];
      if (!document) throw new Error('已上传文档不可访问。');
      if (document.ingestion_status === IngestionTaskStatus.COMPLETED) {
        completeEntry(entry.id);
        return;
      }
      if (
        document.ingestion_status &&
        ActiveStatuses.has(document.ingestion_status)
      ) {
        patchEntry(entry.id, { phase: ImportPhase.Parsing, progress: 30 });
        void pollIngestion(scope, session);
        return;
      }
    }
    if (!sessionCanUse(scope, session)) {
      throw new Error('文件已上传，但当前会话或权限已变更，无法启动解析。');
    }
    await startWorkspaceIngestion(scope.teamId, scope.libraryId, documentId);
    patchEntry(entry.id, { phase: ImportPhase.Parsing, progress: 30 });
    void pollIngestion(scope, session);
  } catch (error) {
    failEntry(entry.id, documentRequestError(error));
  }
}
