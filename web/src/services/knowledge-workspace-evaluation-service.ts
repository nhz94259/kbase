import type { ResponseType } from '@/interfaces/database/base';
import type { WorkspaceEvaluationRecord } from '@/interfaces/database/knowledge-workspace-evaluation';
import type { WorkspaceEvaluationRequest } from '@/interfaces/request/knowledge-workspace-evaluation';
import { registerNextServer } from '@/utils/register-server';

function evaluationPath(teamId: string) {
  return `/api/v1/knowledge-workspace/teams/${encodeURIComponent(teamId)}/evaluations`;
}

const evaluationRequests = registerNextServer({
  list: {
    url: ({ teamId }: { teamId: string }) => evaluationPath(teamId),
    method: 'get',
  },
  run: {
    url: ({ teamId }: { teamId: string }) => evaluationPath(teamId),
    method: 'post',
  },
  save: {
    url: ({ teamId, id }: { teamId: string; id: string }) =>
      `${evaluationPath(teamId)}/${encodeURIComponent(id)}`,
    method: 'patch',
  },
});

function unwrap<T>({ data }: { data: ResponseType<T> }): T {
  if (data?.code !== 0 || data.data === undefined) {
    throw new Error(data?.message || '请求失败，请检查服务连接后重试。');
  }
  return data.data;
}

export const workspaceEvaluationService = {
  async list(teamId: string) {
    return unwrap<WorkspaceEvaluationRecord[]>(
      await evaluationRequests.list(
        { teamId, skipGlobalErrorNotification: true },
        true,
      ),
    );
  },
  async run(teamId: string, request: WorkspaceEvaluationRequest) {
    return unwrap<WorkspaceEvaluationRecord>(
      await evaluationRequests.run(
        { teamId, data: request, skipGlobalErrorNotification: true },
        true,
      ),
    );
  },
  async save(teamId: string, id: string) {
    return unwrap<WorkspaceEvaluationRecord>(
      await evaluationRequests.save(
        { teamId, id, skipGlobalErrorNotification: true },
        true,
      ),
    );
  },
};
