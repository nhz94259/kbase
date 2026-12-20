import type { IChunkImageRef } from './dataset';

export interface WorkspaceEvaluationLibrary {
  id: string;
  name: string;
}

export interface WorkspaceEvaluationResult {
  id: string;
  document_id: string;
  document_name: string;
  library_id: string;
  library_name: string;
  snippet: string;
  score: number;
  page?: number;
  image?: string;
  image_id?: string;
  image_refs?: IChunkImageRef[];
  positions?: number[][];
}

export interface WorkspaceEvaluationRecord {
  id: string;
  created_at: string;
  team_id: string;
  team_name: string;
  libraries: WorkspaceEvaluationLibrary[];
  query: string;
  results: WorkspaceEvaluationResult[];
  saved: boolean;
}
