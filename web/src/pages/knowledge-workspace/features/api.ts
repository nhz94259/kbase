import { documentRequestError } from '@/services/knowledge-workspace-document-service';
import request from '@/utils/next-request';
import { useCallback, useEffect, useState } from 'react';

export type Row = Record<string, unknown>;
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function readRows(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter((item): item is Row => !!item && typeof item === 'object')
    : [];
}

export async function featureRequest<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<T> {
  const config = {
    url: path,
    method,
    data: body,
    timeout: 360000,
    skipGlobalErrorNotification: true,
  };
  const response = await request.request<{
    code: number;
    data: T;
    message: string;
  }>(config);
  if (response.data?.code !== 0) throw new Error(response.data?.message);
  return response.data.data;
}

export function useFeatureList<T>(path: string) {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((key) => key + 1), []);
  useEffect(() => {
    let active = true;
    if (!path) {
      setRows([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    featureRequest<T[]>(path)
      .then((value) => {
        if (active) setRows(value || []);
      })
      .catch((e) => {
        if (active) setError(documentRequestError(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, refreshKey]);
  return { rows, loading, error, refresh };
}
