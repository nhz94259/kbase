import { ArtifactForceGraph } from '@/components/artifact-force-graph';
import type { ReactNode } from 'react';
import type { IArtifactGraph } from '@/interfaces/database/dataset';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { w } from '@/locales/workspace-language';
import {
  documentRequestError,
  listWorkspaceDocuments,
} from '@/services/knowledge-workspace-document-service';
import { FileText, GitBranch, Layers3, Network, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { canEdit, type Library } from '../shared/model';
import {
  featureRequest,
  readRows,
  text,
  useFeatureList,
  type Row,
} from './api';
import { LibraryCompilation } from './library-compilation';
import { PageIndexView } from './page-index-view';
import {
  ControlClass,
  FeatureEmpty,
  FeatureError,
  FeatureHeading,
  timestamp,
} from './panel';

const CompileKinds = [
  { id: 'tree', label: '知识树', icon: GitBranch },
  { id: 'graph', label: '知识图谱', icon: Network },
  { id: 'page_index', label: '页面索引', icon: Layers3 },
];

function compilationGraph(products: Row[]): IArtifactGraph {
  const entities = new Map<string, IArtifactGraph['entities'][number]>();
  const relations: IArtifactGraph['relations'] = [];
  for (const product of products) {
    const meta = (product.Meta || {}) as Row;
    const name = text(meta.name);
    if (meta.kind === 'entity' && name) {
      entities.set(name, {
        slug: name,
        name,
        aliases: [],
        description: text(meta.description),
        type: text(meta.entity_type),
        weight: Number(meta.mention_count) || 1,
      });
    }
    if (meta.kind === 'relation') {
      relations.push({
        from: text(meta.from),
        to: text(meta.to),
        type: text(meta.relation_type),
      });
    }
  }
  return {
    entities: [...entities.values()],
    relations: relations.filter(
      (link) => entities.has(link.from) && entities.has(link.to),
    ),
  };
}

export function CompilationPanel({
  library,
  initialDocumentId,
  scope,
}: {
  library: Library;
  initialDocumentId: string;
  scope?: ReactNode;
}) {
  const teamId = library.teamId;
  const libraryId = library.id;
  const path = `/api/v1/knowledge-workspace/teams/${encodeURIComponent(teamId)}/libraries/${encodeURIComponent(libraryId)}/compilation`;
  const [kind, setKind] = useState('tree');
  const [compilationScope, setCompilationScope] = useState<
    'library' | 'document'
  >(initialDocumentId ? 'document' : 'library');
  const [documents, setDocuments] = useState<
    { id: string; name: string; indexed: boolean }[]
  >([]);
  const [documentId, setDocumentId] = useState('');
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const supportsLibrary = kind === 'graph' || kind === 'tree';
  const showLibrary = supportsLibrary && compilationScope === 'library';
  const history = useFeatureList<Row>(
    !showLibrary && documentId
      ? `${path}?document_id=${encodeURIComponent(documentId)}`
      : '',
  );
  useEffect(() => {
    let active = true;
    listWorkspaceDocuments(teamId, libraryId, { page: 1, page_size: 1000 })
      .then(async (value) => {
        const eligible = value.docs
          .filter((doc) => doc.chunk_count > 0)
          .map((doc) => ({ id: doc.id, name: doc.name, indexed: true }));
        if (
          initialDocumentId &&
          !eligible.some((doc) => doc.id === initialDocumentId)
        ) {
          const target =
            value.docs.find((doc) => doc.id === initialDocumentId) ||
            (
              await listWorkspaceDocuments(teamId, libraryId, {
                id: initialDocumentId,
                page_size: 1,
              })
            ).docs[0];
          if (target)
            eligible.unshift({
              id: target.id,
              name: target.name,
              indexed: target.chunk_count > 0,
            });
        }
        if (!active) return;
        setDocuments(eligible);
        setDocumentId(
          initialDocumentId
            ? eligible.find((doc) => doc.id === initialDocumentId)?.id || ''
            : eligible[0]?.id || '',
        );
        if (
          initialDocumentId &&
          !eligible.some((doc) => doc.id === initialDocumentId)
        )
          setError(w('该文档不存在或已不可访问。'));
      })
      .catch((e) => {
        if (active) setError(documentRequestError(e));
      });
    return () => {
      active = false;
    };
  }, [teamId, libraryId, initialDocumentId]);
  const indexed = documents.find((doc) => doc.id === documentId)?.indexed;
  const filtered = history.rows.filter(
    (row) => row.kind === kind && row.document_id === documentId,
  );
  const artifact = filtered.find((row) => row.id === selected) || filtered[0];
  const products = readRows((artifact?.output as Row | undefined)?.Products);
  const graph = compilationGraph(products);
  async function compile() {
    setBusy(true);
    setError('');
    try {
      const item = await featureRequest<Row>(path, {
        document_id: documentId,
        kind,
      });
      history.refresh();
      setSelected(text(item.id));
    } catch (e) {
      setError(documentRequestError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="@container space-y-5">
      <FeatureHeading
        title="知识编译"
        description="将文档整理为可浏览的结构化知识和知识图谱。"
        actions={scope}
      />
      <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-3">
        {CompileKinds.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            disabled={busy}
            onClick={() => {
              setKind(id);
              setSelected('');
            }}
            className={`flex cursor-default items-center gap-2.5 rounded-lg border px-3 py-3 text-left transition-colors ${kind === id ? 'border-accent-primary/40 bg-accent-primary/5 text-accent-primary' : 'border-border-button hover:bg-bg-card'}`}
          >
            <Icon className="size-5" />
            <span className="text-sm font-medium">{w(label)}</span>
          </button>
        ))}
      </div>
      {supportsLibrary && (
        <div className="flex w-fit items-center gap-1 rounded-md bg-bg-card p-1">
          <button
            disabled={busy}
            onClick={() => setCompilationScope('library')}
            className={`rounded px-3 py-1.5 text-sm ${showLibrary ? 'bg-bg-base font-medium shadow-sm' : 'text-text-secondary'}`}
          >
            {w('全库概览')}
          </button>
          <button
            disabled={busy}
            onClick={() => setCompilationScope('document')}
            className={`rounded px-3 py-1.5 text-sm ${!showLibrary ? 'bg-bg-base font-medium shadow-sm' : 'text-text-secondary'}`}
          >
            {w('单篇编译')}
          </button>
        </div>
      )}
      {showLibrary ? (
        <LibraryCompilation
          path={path}
          libraryId={library.id}
          kind={kind === 'tree' ? 'tree' : 'graph'}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-button p-3">
            <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-text-secondary">
              {w('来源文档')}
              <select
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
                disabled={busy}
                className={`max-w-full ${ControlClass}`}
              >
                {documents.map((doc) => (
                  <option value={doc.id} key={doc.id}>
                    {doc.name}
                  </option>
                ))}
                {!documentId && (
                  <option value="" disabled>
                    {w(documents.length ? '选择文档' : '暂无已索引文档')}
                  </option>
                )}
              </select>
            </label>
            <Button
              variant="accent"
              disabled={!canEdit(library) || !indexed || busy}
              onClick={compile}
            >
              <Play />
              {w(busy ? '运行中' : '开始编译')}
            </Button>
          </div>
          <FeatureError
            message={
              error ||
              history.error ||
              (documentId && !indexed ? w('文档尚未发布索引') : '')
            }
          />
          {busy && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-lg border border-accent-primary/25 bg-accent-primary/5 p-3 text-sm text-accent-primary"
            >
              <span className="size-4 animate-spin rounded-full border-2 border-accent-primary border-t-transparent" />
              {w('正在生成知识产物，请稍候。')}
            </div>
          )}
          {artifact ? (
            <div className="grid min-h-[520px] overflow-hidden rounded-lg border border-border-button @[760px]:grid-cols-[250px_minmax(0,1fr)]">
              <aside className="border-r border-border-button bg-bg-card/40 p-3">
                <div className="flex items-center justify-between border-b border-border-button pb-3">
                  <h3 className="text-sm font-semibold">{w('编译历史')}</h3>
                  <Badge variant="outline">{filtered.length}</Badge>
                </div>
                <div className="mt-2 space-y-1">
                  {filtered.map((row) => (
                    <button
                      key={text(row.id)}
                      onClick={() => setSelected(text(row.id))}
                      className={`flex w-full cursor-default items-start gap-2 rounded-md px-2 py-3 text-left ${row.id === artifact.id ? 'bg-accent-primary/10 text-accent-primary' : 'hover:bg-bg-card'}`}
                    >
                      <FileText className="mt-0.5 size-4 shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">
                          {documents.find((doc) => doc.id === row.document_id)
                            ?.name || w('编译产物')}
                        </span>
                        <span className="block text-xs text-text-secondary">
                          {timestamp(row.created_at)}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </aside>
              <div className="min-w-0 p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-lg font-semibold">
                    {w(
                      CompileKinds.find((item) => item.id === kind)?.label ||
                        '编译产物',
                    )}
                  </h3>
                  <Badge variant="outline">
                    {products.length} {w('项产物')}
                  </Badge>
                </div>
                {kind === 'page_index' ? (
                  <PageIndexView products={products} />
                ) : (
                  <>
                    {graph.entities.length > 0 && (
                      <div className="h-[340px] min-w-0 overflow-hidden rounded-md border border-border-button">
                        <ArtifactForceGraph data={graph} />
                      </div>
                    )}
                    <div className="divide-y divide-border-button">
                      {products.map((product, index) => {
                        const meta = (product.Meta || {}) as Row;
                        const title =
                          text(meta.name) ||
                          text(meta.title) ||
                          text(product.ID);
                        return (
                          <article
                            className="py-4"
                            key={text(product.ID) || index}
                          >
                            <div className="flex items-center gap-2">
                              <h4 className="text-sm font-semibold break-all">
                                {title}
                              </h4>
                              {text(meta.kind) && (
                                <Badge variant="outline">
                                  {text(meta.kind)}
                                </Badge>
                              )}
                            </div>
                            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-text-secondary">
                              {text(product.Content)}
                            </p>
                          </article>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <FeatureEmpty
              loading={history.loading}
              message="暂无编译产物，选择已索引文档开始编译。"
            />
          )}
        </>
      )}
    </div>
  );
}
