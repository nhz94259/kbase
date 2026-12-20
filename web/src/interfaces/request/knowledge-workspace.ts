import type { WorkspaceRole } from '@/interfaces/database/knowledge-workspace';

export interface WorkspaceMemberInput {
  account: string;
  role: WorkspaceRole;
  nickname?: string;
  password?: string;
}
