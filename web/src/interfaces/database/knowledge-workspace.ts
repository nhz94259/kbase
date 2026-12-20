export enum WorkspaceRole {
  Owner = 'owner',
  Admin = 'admin',
  Editor = 'normal',
  Reader = 'reader',
}

export interface WorkspaceTeam {
  id: string;
  name: string;
  description: string;
  role: WorkspaceRole;
  is_member: boolean;
  member_count: number;
}

export interface WorkspaceMember {
  id: string;
  name: string;
  account: string;
  role: WorkspaceRole;
}

export interface WorkspaceLibrary {
  id: string;
  team_id: string;
  name: string;
  role: WorkspaceRole;
  description: string;
  document_count: number;
  image_count?: number;
  updated_at: string;
}

export interface WorkspaceLibraryMember extends WorkspaceMember {
  team_role: WorkspaceRole | null;
  library_role: WorkspaceRole | null;
}

export interface WorkspaceUser {
  id: string;
  nickname?: string;
  account: string;
}

export interface WorkspaceLibraryToken {
  id: string;
  name: string;
  token_hint: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}
