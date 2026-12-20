import { updateSharedText } from '@/lib/editor/shared-markdown';
import type { RemoteSelection } from '@/lib/editor/plugins/collaborator-cursors';
import { getAuthorization } from '@/utils/authorization-util';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { WorkspaceMarkdown } from '@/services/knowledge-workspace-document-service';
import type { Library } from '../shared/model';

type Status = 'connecting' | 'connected' | 'offline' | 'blocked';
interface Collaborator {
  id: string;
  name: string;
}
type Published = WorkspaceMarkdown;
type ServerMessage =
  | {
      type: 'state';
      update: string;
      vector: string;
      published: Published;
      peerId: string;
    }
  | { type: 'update'; update: string; vector: string }
  | { type: 'presence'; members: Collaborator[]; selections: RemoteSelection[] }
  | { type: 'ack'; id: string }
  | { type: 'published'; published: Published }
  | { type: 'saved'; id: string; published: Published }
  | { type: 'error'; id?: string; message: string; status?: number };

const RemoteOrigin = Symbol('workspace-remote');

function base64(bytes: Uint8Array) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function socketUrl(library: Library, documentId: string) {
  const url = new URL(
    `/api/v1/knowledge-workspace/teams/${encodeURIComponent(library.teamId)}/libraries/${encodeURIComponent(library.id)}/documents/${encodeURIComponent(documentId)}/collaboration`,
    window.location.href,
  );
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export function useDocumentCollaboration(
  library: Library,
  documentId: string,
  initial: WorkspaceMarkdown,
) {
  const [doc] = useState(() => new Y.Doc());
  const titleText = doc.getText('title');
  const bodyText = doc.getText('body');
  const [title, setRenderedTitle] = useState(initial.title);
  const [content, setRenderedContent] = useState(initial.content);
  const [published, setPublished] = useState(initial);
  const [status, setStatus] = useState<Status>('connecting');
  const [ready, setReady] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(0);
  const [members, setMembers] = useState<Collaborator[]>([]);
  const [selections, setSelections] = useState<RemoteSelection[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const peerId = useRef('');
  const lastSelection = useRef('');
  const synced = useRef(false);
  const pendingUpdates = useRef(new Set<string>());
  const saveRequest = useRef<{
    id: string;
    resolve: (document: Published) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
  }>();

  function refreshText() {
    setRenderedTitle(titleText.toString());
    setRenderedContent(bodyText.toString());
  }

  function retry() {
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    function rejectSave(message: string) {
      const request = saveRequest.current;
      if (request) {
        clearTimeout(request.timeout);
        request.reject(new Error(message));
        saveRequest.current = undefined;
      }
    }
    function sendUpdate(update: Uint8Array) {
      const socket = socketRef.current;
      if (!synced.current || socket?.readyState !== WebSocket.OPEN) {
        setUnconfirmed(Math.max(1, pendingUpdates.current.size));
        return;
      }
      const id = crypto.randomUUID();
      pendingUpdates.current.add(id);
      setUnconfirmed(pendingUpdates.current.size);
      socket.send(
        JSON.stringify({ type: 'update', id, update: base64(update) }),
      );
    }
    function handleUpdate(update: Uint8Array, origin: unknown) {
      refreshText();
      if (origin !== RemoteOrigin) sendUpdate(update);
    }
    doc.on('update', handleUpdate);

    function connect() {
      if (disposed) return;
      const token = getAuthorization()
        .replace(/^Bearer\s+/i, '')
        .trim();
      if (!token) {
        setStatus('blocked');
        setError('请重新登录后编辑文档。');
        return;
      }
      synced.current = false;
      setStatus('connecting');
      const socket = new WebSocket(socketUrl(library, documentId), [
        'k-collaboration',
        'token.' + token,
      ]);
      socketRef.current = socket;
      socket.onmessage = ({ data }) => {
        if (disposed || socketRef.current !== socket) return;
        let message: ServerMessage;
        try {
          message = JSON.parse(data) as ServerMessage;
        } catch {
          setError('协同服务返回了无效消息。');
          return;
        }
        switch (message.type) {
          case 'state': {
            peerId.current = message.peerId;
            lastSelection.current = '';
            Y.applyUpdate(doc, fromBase64(message.update), RemoteOrigin);
            refreshText();
            setPublished(message.published);
            setReady(true);
            setError('');
            setStatus('connected');
            failures = 0;
            synced.current = true;
            pendingUpdates.current.clear();
            setUnconfirmed(0);
            const missing = Y.encodeStateAsUpdate(
              doc,
              fromBase64(message.vector),
            );
            if (missing.length > 2) sendUpdate(missing);
            break;
          }
          case 'update':
            Y.applyUpdate(doc, fromBase64(message.update), RemoteOrigin);
            break;
          case 'ack':
            pendingUpdates.current.delete(message.id);
            setUnconfirmed(pendingUpdates.current.size);
            break;
          case 'presence':
            setMembers(message.members);
            setSelections(
              (message.selections ?? []).filter(
                (selection) => selection.peerId !== peerId.current,
              ),
            );
            break;
          case 'published':
            setPublished(message.published);
            break;
          case 'saved': {
            setPublished(message.published);
            const request = saveRequest.current;
            if (request?.id === message.id) {
              clearTimeout(request.timeout);
              request.resolve(message.published);
              saveRequest.current = undefined;
            }
            break;
          }
          case 'error':
            setError(message.message);
            if (saveRequest.current?.id === message.id)
              rejectSave(message.message);
            else if (message.id && pendingUpdates.current.has(message.id)) {
              // Do not claim an unaccepted edit was synchronized.
              setStatus('blocked');
            }
            if (message.status === 401 || message.status === 403)
              setStatus('blocked');
            break;
        }
      };
      socket.onclose = (event) => {
        if (disposed || socketRef.current !== socket) return;
        synced.current = false;
        setMembers([]);
        setSelections([]);
        rejectSave('协同连接已断开，请重连后保存。');
        if (event.code === 4401 || event.code === 4403) {
          setStatus('blocked');
          setError('协同编辑权限已失效，请重新登录或联系管理员。');
          return;
        }
        setStatus('offline');
        failures++;
        if (failures <= 5)
          reconnectTimer = setTimeout(
            connect,
            Math.min(1000 * 2 ** failures, 10000),
          );
        else setError('协同服务暂时无法连接，请重试。');
      };
    }
    connect();
    return () => {
      disposed = true;
      clearTimeout(reconnectTimer);
      synced.current = false;
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) socket.close();
      rejectSave('编辑会话已关闭。');
      doc.off('update', handleUpdate);
    };
    // The editor owns one CRDT document throughout all reconnect attempts.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [doc, library.id, library.teamId, documentId, attempt]);

  function setTitle(value: string) {
    if (ready) updateSharedText(titleText, value);
  }
  function setContent(value: string) {
    if (ready) updateSharedText(bodyText, value);
  }
  const setSelection = useCallback(
    (offsets: { anchor: number; focus: number } | null) => {
      const socket = socketRef.current;
      if (
        status !== 'connected' ||
        !synced.current ||
        socket?.readyState !== WebSocket.OPEN
      )
        return;
      const position = (offset: number) =>
        base64(
          Y.encodeRelativePosition(
            Y.createRelativePositionFromTypeIndex(
              bodyText,
              Math.max(0, Math.min(offset, bodyText.length)),
            ),
          ),
        );
      const selection = offsets
        ? { anchor: position(offsets.anchor), focus: position(offsets.focus) }
        : null;
      const payload = JSON.stringify({ type: 'selection', selection });
      if (lastSelection.current === payload) return;
      lastSelection.current = payload;
      socket.send(payload);
    },
    [bodyText, status],
  );
  function publish() {
    return new Promise<Published>((resolve, reject) => {
      const socket = socketRef.current;
      if (
        !synced.current ||
        socket?.readyState !== WebSocket.OPEN ||
        status === 'blocked'
      ) {
        reject(new Error('请在协同服务连接后保存。'));
        return;
      }
      if (saveRequest.current) {
        reject(new Error('正在保存，请稍候。'));
        return;
      }
      const id = crypto.randomUUID();
      saveRequest.current = {
        id,
        resolve,
        reject,
        timeout: setTimeout(() => {
          saveRequest.current = undefined;
          reject(new Error('保存请求超时，请重试。'));
        }, 15000),
      };
      socket.send(JSON.stringify({ type: 'publish', id }));
    });
  }
  return {
    title,
    content,
    bodyText,
    published,
    status,
    ready,
    unconfirmed,
    members,
    selections,
    setSelection,
    error,
    retry,
    setTitle,
    setContent,
    publish,
  };
}
