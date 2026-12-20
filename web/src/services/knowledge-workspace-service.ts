import type {
  WorkspaceLibrary,
  WorkspaceLibraryMember,
  WorkspaceLibraryToken,
  WorkspaceMember,
  WorkspaceRole,
  WorkspaceTeam,
  WorkspaceUser,
} from '@/interfaces/database/knowledge-workspace';
import type { WorkspaceMemberInput } from '@/interfaces/request/knowledge-workspace';
import request from '@/utils/next-request';
import type { AxiosResponse } from 'axios';

const WorkspacePath = '/api/v1/knowledge-workspace';

interface WorkspaceResponse<T> {
  code: number;
  data: T;
  message?: string;
}

function unwrap<T>(response: AxiosResponse<WorkspaceResponse<T>>): T {
  if (response.data?.code !== 0) {
    throw new Error(
      response.data?.message || '请求失败，请检查服务连接后重试。',
    );
  }
  return response.data.data;
}

function teamPath(teamId: string) {
  return `${WorkspacePath}/teams/${encodeURIComponent(teamId)}`;
}

function libraryMemberPath(teamId: string, libraryId: string) {
  return `${teamPath(teamId)}/libraries/${encodeURIComponent(libraryId)}/members`;
}

function libraryTokenPath(teamId: string, libraryId: string) {
  return `${teamPath(teamId)}/libraries/${encodeURIComponent(libraryId)}/tokens`;
}

const PublicRequest = {
  skipToken: true,
  skipGlobalErrorNotification: true,
  headers: {},
};

export const workspaceService = {
  async login(account: string, password: string) {
    const response = await request.post<
      WorkspaceResponse<WorkspaceUser & { access_token: string }>
    >('/api/v1/auth/login', { account, password }, PublicRequest);
    const user = unwrap(response);
    return {
      user,
      authorization: String(
        response.headers.authorization || `Bearer ${user.access_token}`,
      ),
    };
  },
  async logout() {
    return unwrap(
      await request.post<WorkspaceResponse<null>>('/api/v1/auth/logout'),
    );
  },
  async currentUser() {
    return unwrap(
      await request.get<WorkspaceResponse<WorkspaceUser>>('/api/v1/users/me'),
    );
  },
  async listTeams() {
    return (
      unwrap(
        await request.get<WorkspaceResponse<WorkspaceTeam[]>>(
          `${WorkspacePath}/teams`,
        ),
      ) ?? []
    );
  },
  async createTeam(name: string, description: string) {
    return unwrap(
      await request.post<WorkspaceResponse<WorkspaceTeam>>(
        `${WorkspacePath}/teams`,
        { name, description },
      ),
    );
  },
  async listMembers(teamId: string) {
    return (
      unwrap(
        await request.get<WorkspaceResponse<WorkspaceMember[]>>(
          `${teamPath(teamId)}/members`,
        ),
      ) ?? []
    );
  },
  async addMember(teamId: string, member: WorkspaceMemberInput) {
    return unwrap(
      await request.post<WorkspaceResponse<WorkspaceMember>>(
        `${teamPath(teamId)}/members`,
        member,
      ),
    );
  },
  async changeRole(teamId: string, userId: string, role: WorkspaceRole) {
    return unwrap(
      await request.patch<WorkspaceResponse<unknown>>(
        `${teamPath(teamId)}/members/${encodeURIComponent(userId)}`,
        { role },
      ),
    );
  },
  async listLibraries(teamId: string) {
    return (
      unwrap(
        await request.get<WorkspaceResponse<WorkspaceLibrary[]>>(
          `${teamPath(teamId)}/libraries`,
        ),
      ) ?? []
    );
  },
  async createLibrary(teamId: string, name: string, description: string) {
    return unwrap(
      await request.post<WorkspaceResponse<WorkspaceLibrary>>(
        `${teamPath(teamId)}/libraries`,
        { name, description },
      ),
    );
  },
  async listLibraryTokens(teamId: string, libraryId: string) {
    return unwrap(
      await request.get<WorkspaceResponse<WorkspaceLibraryToken[]>>(
        libraryTokenPath(teamId, libraryId),
      ),
    );
  },
  async createLibraryToken(
    teamId: string,
    libraryId: string,
    name: string,
    expiresInDays: number | null,
  ) {
    return unwrap(
      await request.post<
        WorkspaceResponse<WorkspaceLibraryToken & { token: string }>
      >(libraryTokenPath(teamId, libraryId), {
        name,
        expires_in_days: expiresInDays,
      }),
    );
  },
  async revokeLibraryToken(teamId: string, libraryId: string, tokenId: string) {
    return unwrap(
      await request.delete<WorkspaceResponse<null>>(
        `${libraryTokenPath(teamId, libraryId)}/${encodeURIComponent(tokenId)}`,
      ),
    );
  },
  async listLibraryMembers(teamId: string, libraryId: string) {
    return unwrap(
      await request.get<WorkspaceResponse<WorkspaceLibraryMember[]>>(
        libraryMemberPath(teamId, libraryId),
      ),
    );
  },
  async addLibraryMember(
    teamId: string,
    libraryId: string,
    member: WorkspaceMemberInput,
  ) {
    return unwrap(
      await request.post<WorkspaceResponse<WorkspaceMember>>(
        libraryMemberPath(teamId, libraryId),
        member,
      ),
    );
  },
  async changeLibraryRole(
    teamId: string,
    libraryId: string,
    userId: string,
    role: WorkspaceRole | null,
  ) {
    return unwrap(
      await request.patch<WorkspaceResponse<unknown>>(
        `${libraryMemberPath(teamId, libraryId)}/${encodeURIComponent(userId)}`,
        { role },
      ),
    );
  },
};
