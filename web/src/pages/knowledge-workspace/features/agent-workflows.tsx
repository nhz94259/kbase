import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { w } from '@/locales/workspace-language';
import { documentRequestError } from '@/services/knowledge-workspace-document-service';
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge as CanvasEdge,
  type Node as CanvasNode,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowLeft,
  Bot,
  Brain,
  CirclePlay,
  Database,
  GitBranch,
  Play,
  Plus,
  Save,
  Trash2,
  Workflow as WorkflowIcon,
  LogIn,
  MessageSquareText,
  History,
  LibraryBig,
} from 'lucide-react';
import { useCallback, useState } from 'react';
import { canEdit, type Library, type Team } from '../shared/model';
import {
  featureRequest,
  readRows,
  text,
  useFeatureList,
  type Row,
} from './api';
import {
  ControlClass,
  FeatureEmpty,
  FeatureError,
  FeatureHeading,
  timestamp,
} from './panel';

type Kind = 'start' | 'retrieval' | 'memory' | 'llm' | 'condition' | 'output';
interface WorkflowNode {
  id: string;
  kind: Kind;
  label: string;
  x: number;
  y: number;
  prompt?: string;
  top_k?: number;
}
interface WorkflowEdge {
  source: string;
  target: string;
  branch?: string;
}
interface Workflow {
  id: string;
  name: string;
  description: string;
  dataset_ids: string[];
  revision: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  created_at?: string;
  updated_at?: string;
}
type FlowNode = CanvasNode<
  { kind: Kind; label: string; prompt?: string; top_k?: number },
  'workflow'
>;
const NodeKinds = {
  start: { label: '开始', icon: LogIn, color: 'text-slate-600 bg-slate-100' },
  retrieval: {
    label: '知识检索',
    icon: Database,
    color: 'text-emerald-700 bg-emerald-100',
  },
  memory: {
    label: '团队记忆',
    icon: Brain,
    color: 'text-violet-700 bg-violet-100',
  },
  llm: {
    label: '大语言模型',
    icon: Bot,
    color: 'text-indigo-700 bg-indigo-100',
  },
  condition: {
    label: '条件分支',
    icon: GitBranch,
    color: 'text-amber-700 bg-amber-100',
  },
  output: {
    label: '输出',
    icon: MessageSquareText,
    color: 'text-slate-600 bg-slate-100',
  },
} as const;
const AddableKinds: Kind[] = [
  'retrieval',
  'memory',
  'llm',
  'condition',
  'output',
];

function FlowBlock({ data, selected }: NodeProps<FlowNode>) {
  const kind = NodeKinds[data.kind];
  const Icon = kind.icon;
  return (
    <div
      className={`min-w-[170px] rounded-lg border bg-bg-base px-3 py-3 shadow-sm ${selected ? 'border-accent-primary ring-2 ring-accent-primary/20' : 'border-border-button'}`}
    >
      {data.kind !== 'start' && (
        <Handle
          type="target"
          position={Position.Left}
          className="!bg-accent-primary"
        />
      )}
      <div className="flex items-center gap-2.5">
        <span className={`rounded-md p-2 ${kind.color}`}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-medium">{data.label}</div>
          <p className="text-[11px] text-text-secondary">{w(kind.label)}</p>
        </div>
      </div>
      {data.kind === 'condition' ? (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="hit"
            style={{ top: '32%' }}
            className="!bg-accent-primary"
          />
          <Handle
            type="source"
            position={Position.Right}
            id="empty"
            style={{ top: '75%' }}
            className="!bg-slate-400"
          />
        </>
      ) : (
        data.kind !== 'output' && (
          <Handle
            type="source"
            position={Position.Right}
            className="!bg-accent-primary"
          />
        )
      )}
    </div>
  );
}
const NodeTypes = { workflow: FlowBlock };
const canvasNodes = (nodes: WorkflowNode[]): FlowNode[] =>
  nodes.map(({ id, kind, label, x, y, prompt, top_k }) => ({
    id,
    type: 'workflow',
    position: { x, y },
    data: { kind, label, prompt, top_k },
    deletable: kind !== 'start',
  }));
const canvasEdges = (edges: WorkflowEdge[]): CanvasEdge[] =>
  edges.map((e) => ({
    id: `${e.source}-${e.branch || ''}-${e.target}`,
    source: e.source,
    target: e.target,
    sourceHandle: e.branch || null,
    label:
      e.branch === 'hit'
        ? w('有命中')
        : e.branch === 'empty'
          ? w('无命中')
          : undefined,
    type: 'smoothstep',
  }));

function initialWorkflow(libraryId: string): Workflow {
  const kinds: Kind[] = ['start', 'retrieval', 'llm', 'output'];
  return {
    id: '',
    name: w('新建工作流'),
    description: '',
    dataset_ids: [libraryId],
    revision: 0,
    nodes: kinds.map((kind, index) => ({
      id: kind,
      kind,
      label: w(NodeKinds[kind].label),
      x: index * 220,
      y: 120,
      top_k: kind === 'retrieval' ? 5 : undefined,
    })),
    edges: kinds
      .slice(1)
      .map((kind, index) => ({ source: kinds[index], target: kind })),
  };
}

function ResultDetails({ result }: { result: Row }) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border-button bg-bg-base p-4">
        <h4 className="mb-2 font-medium">{w('回答')}</h4>
        <p className="whitespace-pre-wrap break-words text-sm leading-7">
          {text(result.answer)}
        </p>
      </div>
      {!!readRows(result.steps).length && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{w('运行步骤')}</h4>
          {readRows(result.steps).map((step) => (
            <details
              key={text(step.node_id)}
              className="rounded-md border border-border-button p-3"
            >
              <summary className="cursor-default text-sm font-medium">
                {text(step.label) || text(step.kind)}{' '}
                <span className="float-right text-xs text-text-secondary">
                  {Number(step.elapsed_ms)} ms
                </span>
              </summary>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm text-text-secondary">
                {text(step.output)}
              </p>
            </details>
          ))}
        </div>
      )}
      {!!readRows(result.sources).length && (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">
            {w('来源文档')} ({readRows(result.sources).length})
          </h4>
          {readRows(result.sources).map((hit) => (
            <div
              key={text(hit.id)}
              className="rounded-md border border-border-button p-3"
            >
              <a
                className="font-medium text-accent-primary"
                href={`/knowledge-workspace?view=documents&library=${encodeURIComponent(text(hit.library_id))}&document=${encodeURIComponent(text(hit.document_id))}`}
              >
                {text(hit.document_name)}
              </a>
              <p className="mt-1 line-clamp-4 whitespace-pre-wrap break-words text-sm text-text-secondary">
                {text(hit.snippet)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
function WorkflowEditor({
  initial,
  root,
  libraries,
  editable,
  onClose,
  refresh,
}: {
  initial: Workflow;
  root: string;
  libraries: Library[];
  editable: boolean;
  onClose(): void;
  refresh(): void;
}) {
  const [workflow, setWorkflow] = useState(initial);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(
    canvasNodes(initial.nodes),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<CanvasEdge>(
    canvasEdges(initial.edges),
  );
  const [selected, setSelected] = useState<string | undefined>(
    initial.nodes[0]?.id,
  );
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<Row>();
  const [busy, setBusy] = useState<'save' | 'run' | ''>('');
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(!initial.id);
  const current = nodes.find((node) => node.id === selected);
  const editWorkflow = useCallback((patch: Partial<Workflow>) => {
    setWorkflow((old) => ({ ...old, ...patch }));
    setDirty(true);
  }, []);
  const editNode = useCallback(
    (patch: Partial<FlowNode['data']>) => {
      setNodes((old) =>
        old.map((node) =>
          node.id === selected
            ? { ...node, data: { ...node.data, ...patch } }
            : node,
        ),
      );
      setDirty(true);
    },
    [selected, setNodes],
  );
  const onConnect = useCallback(
    (connection: Connection) => {
      if (
        !connection.source ||
        !connection.target ||
        connection.source === connection.target
      )
        return;
      const branch = connection.sourceHandle;
      setEdges((old) => [
        ...old.filter(
          (edge) =>
            edge.source !== connection.source ||
            (edge.sourceHandle || null) !== branch,
        ),
        {
          ...connection,
          id: crypto.randomUUID(),
          type: 'smoothstep',
          label:
            branch === 'hit'
              ? w('有命中')
              : branch === 'empty'
                ? w('无命中')
                : undefined,
        },
      ]);
      setDirty(true);
    },
    [setEdges],
  );
  const addNode = useCallback(
    (kind: Kind) => {
      const id = crypto.randomUUID();
      setNodes((old) => [
        ...old,
        {
          id,
          type: 'workflow',
          data: {
            kind,
            label: w(NodeKinds[kind].label),
            top_k: kind === 'retrieval' ? 5 : undefined,
          },
          position: { x: 160 + old.length * 24, y: 280 },
        },
      ]);
      setSelected(id);
      setDirty(true);
    },
    [setNodes],
  );
  const removeNode = useCallback(() => {
    if (!current || current.data.kind === 'start') return;
    setNodes((old) => old.filter((node) => node.id !== current.id));
    setEdges((old) =>
      old.filter(
        (edge) => edge.source !== current.id && edge.target !== current.id,
      ),
    );
    setSelected(undefined);
    setDirty(true);
  }, [current, setNodes, setEdges]);
  const handleSave = useCallback(async () => {
    setBusy('save');
    setError('');
    try {
      const payload = {
        ...workflow,
        nodes: nodes.map((node) => ({
          id: node.id,
          ...node.data,
          x: node.position.x,
          y: node.position.y,
        })),
        edges: edges.map((edge) => ({
          source: edge.source,
          target: edge.target,
          branch: edge.sourceHandle || undefined,
        })),
      };
      const saved = await featureRequest<Workflow>(
        `${root}/workflows${workflow.id ? '/' + workflow.id : ''}`,
        payload,
        workflow.id ? 'PUT' : 'POST',
      );
      setWorkflow(saved);
      setDirty(false);
      refresh();
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy('');
    }
  }, [workflow, nodes, edges, root, refresh]);
  const handleRun = useCallback(async () => {
    setBusy('run');
    setError('');
    setResult(undefined);
    try {
      setResult(
        await featureRequest<Row>(`${root}/workflows/${workflow.id}/run`, {
          query,
        }),
      );
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy('');
    }
  }, [query, root, workflow.id]);
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={w('返回')}
          >
            <ArrowLeft />
          </Button>
          <div>
            <h2 className="text-lg font-semibold">{workflow.name}</h2>
            <p className="text-xs text-text-secondary">
              {dirty ? w('未保存') : `${w('版本')} ${workflow.revision}`}
            </p>
          </div>
        </div>
        <Button
          variant="accent"
          onClick={handleSave}
          disabled={!editable || !!busy || !dirty}
        >
          <Save />
          {w('保存')}
        </Button>
      </div>
      <FeatureError message={error} />
      <div className="overflow-hidden rounded-lg border border-border-button">
        <div className="flex flex-wrap items-center gap-1 border-b border-border-button bg-bg-base p-2">
          {AddableKinds.map((kind) => {
            const Icon = NodeKinds[kind].icon;
            return (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                key={kind}
                disabled={!editable || !!busy}
                onClick={() => addNode(kind)}
              >
                <Icon />
                {w(NodeKinds[kind].label)}
                <Plus className="size-3 opacity-50" />
              </Button>
            );
          })}
        </div>
        <div className="grid min-h-[480px] grid-cols-1 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div
            className="h-[480px] min-w-0 bg-bg-card"
            aria-label={w('工作流画布')}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={(changes) => {
                onNodesChange(changes);
                if (
                  changes.some(
                    (change) =>
                      change.type === 'position' || change.type === 'remove',
                  )
                )
                  setDirty(true);
              }}
              onEdgesChange={(changes) => {
                onEdgesChange(changes);
                if (changes.some((change) => change.type === 'remove'))
                  setDirty(true);
              }}
              onConnect={onConnect}
              nodeTypes={NodeTypes}
              onNodeClick={(_, node) => setSelected(node.id)}
              nodesDraggable={editable && !busy}
              nodesConnectable={editable && !busy}
              deleteKeyCode={editable ? ['Backspace', 'Delete'] : null}
              fitView
              fitViewOptions={{ padding: 0.2 }}
              minZoom={0.2}
              maxZoom={1.7}
              proOptions={{ hideAttribution: true }}
            >
              <Background color="#c8ccc9" gap={18} size={1} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
          <aside className="space-y-4 border-t border-border-button bg-bg-base p-4 xl:border-l xl:border-t-0">
            <h3 className="font-semibold text-sm">{w('工作流配置')}</h3>
            <label className="block space-y-1 text-xs text-text-secondary">
              {w('名称')}
              <Input
                value={workflow.name}
                disabled={!editable}
                onChange={(e) => editWorkflow({ name: e.target.value })}
              />
            </label>
            <label className="block space-y-1 text-xs text-text-secondary">
              {w('知识库')}
              <select
                className={`w-full ${ControlClass}`}
                value={workflow.dataset_ids[0] || ''}
                disabled={!editable}
                onChange={(e) =>
                  editWorkflow({ dataset_ids: [e.target.value] })
                }
              >
                {libraries.map((lib) => (
                  <option key={lib.id} value={lib.id}>
                    {lib.name}
                  </option>
                ))}
              </select>
            </label>
            {current && (
              <div className="space-y-3 border-t border-border-button pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">{w('节点配置')}</h3>
                  <Badge variant="outline">
                    {w(NodeKinds[current.data.kind].label)}
                  </Badge>
                </div>
                <label className="block space-y-1 text-xs text-text-secondary">
                  {w('节点名称')}
                  <Input
                    disabled={!editable}
                    value={current.data.label}
                    onChange={(e) => editNode({ label: e.target.value })}
                  />
                </label>
                {current.data.kind === 'retrieval' && (
                  <label className="block space-y-1 text-xs text-text-secondary">
                    Top K
                    <Input
                      type="number"
                      min={1}
                      max={50}
                      value={current.data.top_k || 5}
                      disabled={!editable}
                      onChange={(e) =>
                        editNode({ top_k: Number(e.target.value) })
                      }
                    />
                  </label>
                )}
                {current.data.kind === 'llm' && (
                  <label className="block space-y-1 text-xs text-text-secondary">
                    {w('系统提示词')}
                    <Textarea
                      rows={5}
                      value={current.data.prompt || ''}
                      onChange={(e) => editNode({ prompt: e.target.value })}
                      disabled={!editable}
                      placeholder={w('根据知识库资料回答用户问题')}
                    />
                  </label>
                )}
                {current.data.kind === 'condition' && (
                  <p className="text-xs text-text-secondary">
                    {w('按照知识检索是否有命中选择分支。')}
                  </p>
                )}
                {editable && current.data.kind !== 'start' && (
                  <Button variant="danger" size="sm" onClick={removeNode}>
                    <Trash2 />
                    {w('删除节点')}
                  </Button>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
      <div className="rounded-lg border border-border-button p-4 space-y-3">
        <div className="flex items-center gap-2">
          <CirclePlay className="size-5 text-accent-primary" />
          <h3 className="font-medium">{w('工作流试运行')}</h3>
        </div>
        <div className="flex gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={w('请输入查询内容')}
          />
          <Button
            variant="accent"
            onClick={handleRun}
            disabled={dirty || !query.trim() || !!busy}
          >
            <Play />
            {w(busy === 'run' ? '运行中' : '运行')}
          </Button>
        </div>
        {result && <ResultDetails result={result} />}
      </div>
    </section>
  );
}

export function AgentWorkflows({
  root,
  team,
  libraries,
}: {
  root: string;
  team: Team;
  libraries: Library[];
}) {
  const workflows = useFeatureList<Workflow>(`${root}/agents/workflows`);
  const history = useFeatureList<Row>(`${root}/agents/runs`);
  const [editing, setEditing] = useState<Workflow>();
  const [mode, setMode] = useState<'workflows' | 'quick' | 'history'>(
    'workflows',
  );
  const [query, setQuery] = useState('');
  const [libraryId, setLibraryId] = useState(libraries[0]?.id || '');
  const [useMemory, setUseMemory] = useState(false);
  const [result, setResult] = useState<Row>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = canEdit(team);
  const create = useCallback(
    () => setEditing(initialWorkflow(libraryId || libraries[0]?.id || '')),
    [libraryId, libraries],
  );
  const close = useCallback(() => {
    setEditing(undefined);
    workflows.refresh();
    history.refresh();
  }, [workflows, history]);
  const execute = useCallback(async () => {
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      setResult(
        await featureRequest<Row>(`${root}/agents/run`, {
          query,
          dataset_ids: [libraryId],
          use_memory: useMemory,
        }),
      );
      history.refresh();
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy(false);
    }
  }, [root, query, libraryId, useMemory, history]);
  const remove = useCallback(
    async (id: string) => {
      try {
        await featureRequest(
          `${root}/agents/workflows/${id}`,
          undefined,
          'DELETE',
        );
        workflows.refresh();
      } catch (e) {
        setError(documentRequestError(e));
      }
    },
    [root, workflows],
  );
  if (editing)
    return (
      <ReactFlowProvider>
        <WorkflowEditor
          key={editing.id || 'new'}
          initial={editing}
          root={`${root}/agents`}
          libraries={libraries}
          editable={editable}
          onClose={close}
          refresh={workflows.refresh}
        />
      </ReactFlowProvider>
    );
  return (
    <div className="space-y-5">
      <FeatureHeading
        title="Agent 工作流"
        description="编排检索、记忆和模型节点，构建团队知识助手。"
        actions={
          <Button
            variant="accent"
            disabled={!editable || !libraries.length}
            onClick={create}
          >
            <Plus />
            {w('新建工作流')}
          </Button>
        }
      />
      <div className="flex gap-1 border-b border-border-button">
        <Button
          variant={mode === 'workflows' ? 'secondary' : 'ghost'}
          onClick={() => setMode('workflows')}
        >
          <WorkflowIcon />
          {w('工作流')}
        </Button>
        <Button
          variant={mode === 'quick' ? 'secondary' : 'ghost'}
          onClick={() => setMode('quick')}
        >
          <Bot />
          {w('快捷问答')}
        </Button>
        <Button
          variant={mode === 'history' ? 'secondary' : 'ghost'}
          onClick={() => setMode('history')}
        >
          <History />
          {w('运行记录')}
        </Button>
      </div>
      <FeatureError
        message={
          error ||
          (mode === 'workflows'
            ? workflows.error
            : mode === 'history'
              ? history.error
              : '')
        }
      />
      {mode === 'workflows' &&
        (workflows.rows.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {workflows.rows.map((item) => (
              <article
                key={item.id}
                className="rounded-lg border border-border-button bg-bg-base p-4 transition-colors hover:border-border-default"
              >
                <button
                  onClick={() => setEditing(item)}
                  className="flex w-full cursor-default items-start gap-3 text-left"
                >
                  <span className="rounded-lg bg-accent-primary/10 p-3 text-accent-primary">
                    <WorkflowIcon className="size-6" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">
                      {item.name}
                    </span>
                    <span className="mt-1 block text-xs text-text-secondary">
                      {item.nodes.length} {w('个节点')} · {w('版本')}{' '}
                      {item.revision}
                    </span>
                  </span>
                </button>
                <p className="mt-3 flex items-center gap-2 truncate text-sm text-text-secondary">
                  <LibraryBig className="size-4 shrink-0" />
                  {
                    libraries.find((lib) => lib.id === item.dataset_ids[0])
                      ?.name
                  }
                </p>
                <div className="mt-4 flex items-center justify-between border-t border-border-button pt-3">
                  <span className="text-xs text-text-secondary">
                    {timestamp(item.updated_at)}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditing(item)}
                    >
                      {w('打开')}
                    </Button>
                    {editable && (
                      <ConfirmDeleteDialog
                        title={w('删除工作流')}
                        onOk={() => remove(item.id)}
                      >
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={w('删除工作流')}
                        >
                          <Trash2 />
                        </Button>
                      </ConfirmDeleteDialog>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <FeatureEmpty
            loading={workflows.loading}
            message="还没有工作流，创建并连接节点开始编排。"
            action={
              editable && (
                <Button variant="outline" onClick={create}>
                  <Plus />
                  {w('新建工作流')}
                </Button>
              )
            }
          />
        ))}
      {mode === 'quick' && (
        <div className="space-y-4 rounded-lg border border-border-button p-4">
          <label className="flex items-center gap-2 text-sm">
            {w('知识库')}
            <select
              className={ControlClass}
              value={libraryId}
              onChange={(e) => setLibraryId(e.target.value)}
            >
              {libraries.map((lib) => (
                <option value={lib.id} key={lib.id}>
                  {lib.name}
                </option>
              ))}
            </select>
          </label>
          <Textarea
            rows={4}
            placeholder={w('请输入查询内容')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={useMemory}
                onChange={(e) => setUseMemory(e.target.checked)}
              />
              {w('使用团队记忆')}
            </label>
            <Button
              variant="accent"
              disabled={busy || !query.trim() || !libraryId}
              onClick={execute}
            >
              <Play />
              {w(busy ? '运行中' : '执行 Agent')}
            </Button>
          </div>
          {result && <ResultDetails result={result} />}
        </div>
      )}
      {mode === 'history' &&
        (history.rows.length ? (
          <div className="space-y-3">
            {history.rows.map((row) => (
              <details
                key={text(row.id)}
                className="rounded-lg border border-border-button p-4"
              >
                <summary className="cursor-default font-medium">
                  {text(row.workflow_name)
                    ? `${text(row.workflow_name)} · `
                    : ''}
                  {text(row.query)}
                  <span className="float-right text-xs font-normal text-text-secondary">
                    {timestamp(row.created_at)}
                  </span>
                </summary>
                <div className="mt-4">
                  <ResultDetails result={row} />
                </div>
              </details>
            ))}
          </div>
        ) : (
          <FeatureEmpty loading={history.loading} message="暂无运行记录" />
        ))}
    </div>
  );
}
