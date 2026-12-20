import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { w } from '@/locales/workspace-language';
import {
  Cable,
  ClipboardCopy,
  KeyRound,
  ListTree,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';
import { canAdmin, type Library } from '../shared/model';
import { LibraryTokensDialog } from '../libraries/library-tokens';
import { FeatureError, FeatureHeading } from './panel';
import { type Row, readRows, text } from './api';

export function McpPanel({
  library,
  scope,
}: {
  library?: Library;
  scope?: React.ReactNode;
}) {
  const [token, setToken] = useState('');
  const [tools, setTools] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [managing, setManaging] = useState(false);
  const url = window.location.origin + '/mcp';
  const config = JSON.stringify(
    {
      mcpServers: {
        kbase: { url, headers: { Authorization: 'Bearer YOUR_LIBRARY_TOKEN' } },
      },
    },
    null,
    2,
  );
  async function test() {
    setBusy(true);
    setError('');
    setConnected(false);
    setTools([]);
    try {
      async function rpc(method: string, id: number, params: Row) {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token.trim()}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            'MCP-Protocol-Version': '2025-03-26',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        if (!response.ok) throw new Error(w('连接失败，请检查 Token。'));
        const value = await response.json();
        if (value.error || !value.result)
          throw new Error(w('MCP 协议调用失败'));
        return value.result as Row;
      }
      await rpc('initialize', 1, {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'KBase', version: '1' },
      });
      const scope = await rpc('tools/call', 2, {
        name: 'ragflow_list_datasets',
        arguments: { page: 1, page_size: 10 },
      });
      if (
        !library ||
        scope.isError ||
        !JSON.stringify(scope).includes(library.id)
      )
        throw new Error(w('Token 与所选知识库不匹配'));
      setTools(readRows((await rpc('tools/list', 3, {})).tools));
      setConnected(true);
      setToken('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-5">
      <FeatureHeading
        title="MCP 服务"
        description="通过标准 MCP 协议将知识库检索接入外部 Agent 和开发工具。"
        actions={
          <>
            {scope}
            {library && canAdmin(library) && (
              <Button variant="outline" onClick={() => setManaging(true)}>
                <KeyRound />
                {w('Token 管理')}
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-border-button p-5 space-y-4">
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-accent-primary/10 p-2.5 text-accent-primary">
              <Cable className="size-5" />
            </span>
            <div>
              <h3 className="font-semibold">{w('服务地址')}</h3>
              <p className="text-xs text-text-secondary">Streamable HTTP</p>
            </div>
            <Badge className="ml-auto" variant="outline">
              {w('可用')}
            </Badge>
          </div>
          <div className="flex gap-2">
            <Input readOnly value={url} />
            <Button
              variant="outline"
              size="icon"
              onClick={() => navigator.clipboard.writeText(url)}
              aria-label={w('复制链接')}
            >
              <ClipboardCopy />
            </Button>
          </div>
          <div className="flex gap-2 rounded-md bg-bg-card p-3 text-sm text-text-secondary">
            <ShieldCheck className="size-5 shrink-0 text-accent-primary" />
            {w(
              '使用知识库 API Token 连接 MCP，检索范围为当前 Token 对应的知识库。',
            )}
          </div>
          <h3 className="text-sm font-medium">{w('测试连接')}</h3>
          <div className="flex gap-2">
            <Input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="kb_…"
              autoComplete="off"
            />
            <Button
              variant="accent"
              disabled={busy || !token.trim() || !library}
              onClick={test}
            >
              {w(busy ? '运行中' : '测试连接')}
            </Button>
          </div>
          <FeatureError message={error} />
          {connected && (
            <p className="text-sm text-accent-primary" role="status">
              {w('连接成功')}
            </p>
          )}
        </section>
        <section className="rounded-lg border border-border-button p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">{w('客户端连接配置')}</h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigator.clipboard.writeText(config)}
            >
              <ClipboardCopy />
              {w('复制')}
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-md bg-bg-card p-4 text-xs leading-6">
            {config}
          </pre>
          <p className="text-xs text-text-secondary">
            {w('将占位符替换为当前知识库的 API Token。')}
          </p>
        </section>
      </div>
      <section className="overflow-hidden rounded-lg border border-border-button">
        <div className="border-b border-border-button p-4 font-medium">
          {w('知识库工具')}
        </div>
        {[
          {
            name: 'ragflow_list_datasets',
            desc: '查看 Token 对应的知识库',
            icon: ListTree,
          },
          {
            name: 'ragflow_retrieval',
            desc: '执行混合召回和重排序，返回来源与片段',
            icon: Search,
          },
        ].map(({ name, desc, icon: Icon }) => (
          <div
            className="flex items-center gap-3 border-b border-border-button px-4 py-4 last:border-b-0"
            key={name}
          >
            <span className="rounded-md bg-bg-card p-2">
              <Icon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-sm font-medium">{name}</p>
              <p className="text-xs text-text-secondary">{w(desc)}</p>
            </div>
            {connected && tools.some((item) => text(item.name) === name) && (
              <Badge variant="outline" className="text-accent-primary">
                {w('已验证')}
              </Badge>
            )}
          </div>
        ))}
      </section>
      {managing && library && (
        <LibraryTokensDialog
          library={library}
          onClose={() => setManaging(false)}
        />
      )}
    </div>
  );
}
