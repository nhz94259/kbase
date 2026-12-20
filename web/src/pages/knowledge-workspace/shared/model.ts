import { w } from '@/locales/workspace-language';
import {
  WorkspaceRole as Role,
  type WorkspaceLibrary,
  type WorkspaceMember,
  type WorkspaceTeam,
  type WorkspaceUser,
} from '@/interfaces/database/knowledge-workspace';
import type { WorkspaceMemberInput } from '@/interfaces/request/knowledge-workspace';
import { workspaceService } from '@/services/knowledge-workspace-service';
import { isAxiosError } from 'axios';
import dayjs from 'dayjs';
import { create } from 'zustand';

export { Role };

export const RoleLabels: Record<Role, string> = {
  [Role.Owner]: '管理员',
  [Role.Admin]: '管理员',
  [Role.Editor]: 'role.editor',
  [Role.Reader]: '只读',
};

export type Member = WorkspaceMember;

export interface Team {
  id: string;
  name: string;
  description: string;
  role: Role;
  isMember: boolean;
  memberCount: number;
  members: Member[];
}

export interface DocumentEntry {
  id: string;
  name: string;
  bytes: number;
  updatedAt: string;
  snippet?: string;
  page?: number;
  image?: string;
  status?: string;
  progress?: number;
  reason?: string;
}

export interface Library {
  id: string;
  teamId: string;
  name: string;
  role: Role;
  description: string;
  updatedAt: string;
  documentCount: number;
  imageCount?: number;
  documents: DocumentEntry[];
}

export function canAdmin(resource: { role: Role }) {
  return resource.role === Role.Owner || resource.role === Role.Admin;
}

export function canEdit(resource: { role: Role }) {
  return canAdmin(resource) || resource.role === Role.Editor;
}

export function errorMessage(error: unknown) {
  if (
    isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message
  ) {
    return w(error.response.data.message);
  }
  return w(error instanceof Error ? error.message : '操作失败，请重试。');
}

function mapLibrary(library: WorkspaceLibrary): Library {
  return {
    id: library.id,
    teamId: library.team_id,
    name: library.name,
    role: library.role,
    description: library.description ?? '',
    updatedAt:
      library.updated_at && dayjs(library.updated_at).isValid()
        ? dayjs(library.updated_at).format('YYYY-MM-DD HH:mm')
        : library.updated_at || '',
    documentCount: library.document_count ?? 0,
    imageCount: library.image_count,
    documents: [],
  };
}

function mapTeam(team: WorkspaceTeam, members: Member[]): Team {
  return {
    id: team.id,
    name: team.name,
    description: team.description ?? '',
    role: team.role,
    isMember: team.is_member,
    memberCount: team.member_count ?? members.length,
    members,
  };
}

interface WorkspaceState {
  teams: Team[];
  libraries: Library[];
  user?: WorkspaceUser;
  activeTeamId: string;
  loading: boolean;
  error: string;
  selectTeam: (id: string) => void;
  refresh: () => Promise<void>;
  createTeam: (name: string, description: string) => Promise<string>;
  createLibrary: (
    teamId: string,
    name: string,
    description: string,
  ) => Promise<string>;
  addMember: (teamId: string, member: WorkspaceMemberInput) => Promise<void>;
  changeRole: (teamId: string, memberId: string, role: Role) => Promise<void>;
}

const SelectionKey = 'ragflow-workspace-active-team';

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  teams: [],
  libraries: [],
  activeTeamId: sessionStorage.getItem(SelectionKey) || '',
  loading: true,
  error: '',
  selectTeam: (id) => {
    sessionStorage.setItem(SelectionKey, id);
    set({ activeTeamId: id });
  },
  refresh: async () => {
    try {
      const [user, teams] = await Promise.all([
        workspaceService.currentUser(),
        workspaceService.listTeams(),
      ]);
      const details = await Promise.all(
        teams.map(async (team) => {
          const [members, libraries] = await Promise.all([
            team.is_member
              ? workspaceService.listMembers(team.id)
              : Promise.resolve([]),
            workspaceService.listLibraries(team.id),
          ]);
          return {
            team: mapTeam(team, members),
            libraries: libraries.map(mapLibrary),
          };
        }),
      );
      const activeTeamId = teams.some((team) => team.id === get().activeTeamId)
        ? get().activeTeamId
        : teams[0]?.id || '';
      set({
        user,
        teams: details.map((detail) => detail.team),
        libraries: details.flatMap((detail) => detail.libraries),
        activeTeamId,
        loading: false,
        error: '',
      });
    } catch (error) {
      set({
        teams: [],
        libraries: [],
        user: undefined,
        loading: false,
        error: errorMessage(error),
      });
    }
  },
  createTeam: async (name, description) => {
    const team = await workspaceService.createTeam(name, description);
    get().selectTeam(team.id);
    await get().refresh();
    return team.id;
  },
  createLibrary: async (teamId, name, description) => {
    const library = await workspaceService.createLibrary(
      teamId,
      name,
      description,
    );
    await get().refresh();
    return library.id;
  },
  addMember: async (teamId, member) => {
    await workspaceService.addMember(teamId, member);
    await get().refresh();
  },
  changeRole: async (teamId, memberId, role) => {
    await workspaceService.changeRole(teamId, memberId, role);
    await get().refresh();
  },
}));
