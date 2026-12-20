export enum IndexTaskState {
  Pending = 'pending',
  Queued = 'queued',
  Parsing = 'parsing',
  Embedding = 'embedding',
  Retrying = 'retrying',
  Published = 'published',
  Failed = 'failed',
  Stopping = 'stopping',
  Stopped = 'stopped',
}

export interface WorkspaceIndexTask {
  id: string;
  library_id: string;
  library_name: string;
  name: string;
  parent_path: string;
  revision: number;
  published_revision: number | null;
  state: IndexTaskState;
  ingestion_stage: string;
  progress: number;
  progress_msg: string;
  chunk_count: number;
  queued_at: number;
  retry_at: number;
  retry_count: number;
  updated_at: string;
  content_updated_at: string | null;
  content_updated_by: string | null;
  content_update_source: '' | 'user' | 'source_sync';
  operator_name: string | null;
}

export interface WorkspaceIndexTaskPage {
  tasks: WorkspaceIndexTask[];
  total: number;
  summary: { total: number; counts: Record<IndexTaskState, number> };
}
