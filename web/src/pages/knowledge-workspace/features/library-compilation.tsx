import { ArtifactForceGraph } from '@/components/artifact-force-graph';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type {
  IArtifactGraphEntity,
  IArtifactGraphRelation,
} from '@/interfaces/database/dataset';
import { w } from '@/locales/workspace-language';
import { documentRequestError } from '@/services/knowledge-workspace-document-service';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronRight,
  FileText,
  Folder,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { featureRequest } from './api';
import { FeatureEmpty, FeatureError } from './panel';

interface Evidence {
  chunk_id: string;
  quote: string;
  start: number;
  end: number;
}

interface Claim {
  name: string;
  evidence: Evidence[];
}

interface CompiledDocument {
  id: string;
  name: string;
  parent_path: string;
  indexed: boolean;
  tree?: { artifact_id: string; summary: string; claims: Claim[] };
  graph_artifact_id?: string;
}

interface GraphSource {
  document_id: string;
  source_chunk_ids: string[];
  description: string;
}

interface GraphEntity extends IArtifactGraphEntity {
  sources: GraphSource[];
}

interface GraphRelation extends IArtifactGraphRelation {
  sources: GraphSource[];
}

interface CompilationOverview {
  documents: CompiledDocument[];
  indexed_documents: number;
  tree_documents: number;
  graph_documents: number;
  claims: number;
  evidence_claims: number;
  graph: {
    entities: GraphEntity[];
    relations: GraphRelation[];
    skipped_relations: number;
  };
}

interface DocumentGroup {
  name: string;
  path: string;
  groups: DocumentGroup[];
  documents: CompiledDocument[];
}

function groupDocuments(documents: CompiledDocument[]): DocumentGroup {
  const root: DocumentGroup = { name: '', path: '', groups: [], documents: [] };
  for (const document of documents) {
    let group = root;
    for (const name of document.parent_path.split('/').filter(Boolean)) {
      let child = group.groups.find((item) => item.name === name);
      if (!child) {
        child = {
          name,
          path: [group.path, name].filter(Boolean).join('/'),
          groups: [],
          documents: [],
        };
        group.groups.push(child);
      }
      group = child;
    }
    group.documents.push(document);
  }
  return root;
}

function DirectoryNodes({
  group,
  selectedId,
  onSelect,
}: {
  group: DocumentGroup;
  selectedId?: string;
  onSelect(id: string): void;
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      {group.groups.map((child) => (
        <details className="group min-w-0" key={child.path} open>
          <summary className="flex min-w-0 cursor-default list-none items-center gap-1.5 rounded px-1.5 py-2 text-sm font-medium hover:bg-bg-card">
            <ChevronRight className="size-3.5 shrink-0 text-text-secondary group-open:rotate-90" />
            <Folder className="size-4 shrink-0 text-text-secondary" />
            <span className="truncate" title={child.name}>
              {child.name}
            </span>
          </summary>
          <div className="ml-3 border-l border-border-button pl-2">
            <DirectoryNodes
              group={child}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          </div>
        </details>
      ))}
      {group.documents.map((document) => (
        <button
          key={document.id}
          onClick={() => onSelect(document.id)}
          className={`flex w-full min-w-0 cursor-default items-center gap-2 rounded px-2 py-2 text-left text-sm ${selectedId === document.id ? 'bg-accent-primary/10 text-accent-primary' : 'hover:bg-bg-card'}`}
        >
          <FileText className="size-3.5 shrink-0 text-text-secondary" />
          <span className="min-w-0 flex-1 truncate" title={document.name}>
            {document.name}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-text-secondary">
            {document.tree ? document.tree.claims.length : w('未编译')}
          </span>
        </button>
      ))}
    </div>
  );
}

function SourceLink({
  libraryId,
  document,
}: {
  libraryId: string;
  document: CompiledDocument;
}) {
  const query = new URLSearchParams({
    view: 'documents',
    library: libraryId,
    document: document.id,
  });
  return (
    <Link
      className="min-w-0 break-words text-sm text-accent-primary hover:underline"
      to={`/knowledge-workspace?${query.toString()}`}
    >
      {document.name}
    </Link>
  );
}

function KnowledgeTree({
  documents,
  libraryId,
}: {
  documents: CompiledDocument[];
  libraryId: string;
}) {
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState('');
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return documents.filter((document) =>
      `${document.parent_path} ${document.name}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [documents, search]);
  const groups = useMemo(() => groupDocuments(filtered), [filtered]);
  const selected =
    filtered.find((document) => document.id === selection) ||
    filtered.find((document) => document.tree) ||
    filtered[0];
  return (
    <div className="grid min-h-[540px] overflow-hidden rounded-lg border border-border-button @[760px]:grid-cols-[300px_minmax(0,1fr)]">
      <aside className="min-w-0 border-b border-border-button bg-bg-card/40 p-3 @[760px]:border-b-0 @[760px]:border-r">
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
          <Input
            className="pl-9"
            placeholder={w('搜索文档')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="max-h-[650px] overflow-y-auto pr-1">
          <DirectoryNodes
            group={groups}
            selectedId={selected?.id}
            onSelect={setSelection}
          />
          {!filtered.length && (
            <p className="px-2 py-6 text-center text-sm text-text-secondary">
              {w('暂无文档')}
            </p>
          )}
        </div>
      </aside>
      <section className="min-w-0 p-5 md:p-6">
        {selected?.tree ? (
          <>
            <div className="mb-5 space-y-2">
              <h3 className="break-words text-lg font-semibold">
                {selected.name}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  {selected.tree.claims.length} {w('条事实')}
                </Badge>
                <SourceLink libraryId={libraryId} document={selected} />
              </div>
            </div>
            {selected.tree.summary && (
              <div className="mb-6 rounded-md border border-border-button bg-bg-card/30 p-4">
                <h4 className="mb-2 text-sm font-semibold">{w('知识摘要')}</h4>
                <p className="whitespace-pre-wrap break-words text-sm leading-7 text-text-secondary">
                  {selected.tree.summary}
                </p>
              </div>
            )}
            <h4 className="mb-2 text-sm font-semibold">
              {w('事实与原文证据')}
            </h4>
            <div className="divide-y divide-border-button">
              {selected.tree.claims.map((claim, index) => (
                <details key={`${index}-${claim.name}`} className="group py-3">
                  <summary className="flex min-w-0 list-none items-start gap-2 text-sm">
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-text-secondary group-open:rotate-90" />
                    <span className="min-w-0 flex-1 break-words">
                      {claim.name}
                    </span>
                    <span className="shrink-0 text-xs text-text-secondary">
                      {claim.evidence.length
                        ? `${claim.evidence.length} ${w('原文证据')}`
                        : w('无证据')}
                    </span>
                  </summary>
                  {claim.evidence.map((evidence, evidenceIndex) => (
                    <blockquote
                      key={`${evidence.chunk_id}-${evidence.start}-${evidenceIndex}`}
                      className="ml-6 mt-2 whitespace-pre-wrap break-words border-l-2 border-accent-primary/40 py-1 pl-3 text-sm leading-6 text-text-secondary"
                    >
                      {evidence.quote}
                    </blockquote>
                  ))}
                </details>
              ))}
              {!selected.tree.claims.length && (
                <p className="py-4 text-sm text-text-secondary">
                  {w('暂无编译事实')}
                </p>
              )}
            </div>
          </>
        ) : (
          <FeatureEmpty message="当前文档尚无知识树产物。" />
        )}
      </section>
    </div>
  );
}

function KnowledgeGraph({
  graph,
  documents,
  libraryId,
}: {
  graph: CompilationOverview['graph'];
  documents: CompiledDocument[];
  libraryId: string;
}) {
  const [search, setSearch] = useState('');
  const [selectedSlug, setSelectedSlug] = useState('');
  const docs = useMemo(
    () => new Map(documents.map((doc) => [doc.id, doc])),
    [documents],
  );
  const nodes = useMemo(
    () => new Map(graph.entities.map((entity) => [entity.slug, entity])),
    [graph.entities],
  );
  const visible = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return graph;
    const matches = new Set(
      graph.entities
        .filter((entity) => entity.name.toLowerCase().includes(keyword))
        .map((entity) => entity.slug),
    );
    const related = graph.relations.filter(
      (relation) => matches.has(relation.from) || matches.has(relation.to),
    );
    const included = new Set(matches);
    for (const relation of related) {
      included.add(relation.from);
      included.add(relation.to);
    }
    return {
      entities: graph.entities.filter((entity) => included.has(entity.slug)),
      relations: related,
    };
  }, [graph, search]);
  const selected =
    visible.entities.find((entity) => entity.slug === selectedSlug) ||
    visible.entities.reduce<GraphEntity | undefined>(
      (best, entity) => (!best || entity.weight > best.weight ? entity : best),
      undefined,
    );
  const relations = selected
    ? visible.relations.filter(
        (relation) =>
          relation.from === selected.slug || relation.to === selected.slug,
      )
    : [];

  function sources(items: GraphSource[]) {
    return (
      <div className="space-y-2">
        {items.map((source, index) => {
          const doc = docs.get(source.document_id);
          return (
            <div
              key={`${source.document_id}-${index}`}
              className="min-w-0 space-y-1"
            >
              {doc && <SourceLink libraryId={libraryId} document={doc} />}
              <p className="break-words text-xs leading-5 text-text-secondary">
                {source.description}
              </p>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border-button">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-button px-4 py-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
          <Input
            className="pl-9"
            placeholder={w('搜索实体')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <span className="text-xs text-text-secondary">
          {visible.entities.length} / {graph.entities.length} {w('个实体')} ·{' '}
          {visible.relations.length} {w('条关系')}
        </span>
      </div>
      <div className="grid min-w-0 @[950px]:grid-cols-[minmax(0,1fr)_300px]">
        <div className="h-[580px] min-w-0 overflow-hidden">
          {visible.entities.length ? (
            <ArtifactForceGraph
              data={visible}
              onNodeClick={(node) => setSelectedSlug(node.slug)}
              highlightNodeId={
                selectedSlug && selected?.slug === selectedSlug
                  ? selectedSlug
                  : undefined
              }
            />
          ) : (
            <FeatureEmpty message="暂无匹配实体。" />
          )}
        </div>
        <aside className="min-w-0 border-t border-border-button p-4 @[950px]:max-h-[580px] @[950px]:overflow-y-auto @[950px]:border-l @[950px]:border-t-0">
          {selected && (
            <div className="min-w-0 space-y-4">
              <div className="min-w-0 space-y-2">
                <Badge variant="outline">{selected.type || w('实体')}</Badge>
                <h3 className="break-words text-base font-semibold">
                  {selected.name}
                </h3>
                <p className="break-words text-sm leading-6 text-text-secondary">
                  {selected.description}
                </p>
              </div>
              <section className="space-y-2 border-t border-border-button pt-3">
                <h4 className="text-sm font-medium">{w('来源文档')}</h4>
                {sources(selected.sources)}
              </section>
              <section className="space-y-2 border-t border-border-button pt-3">
                <h4 className="text-sm font-medium">
                  {w('关联关系')} · {relations.length}
                </h4>
                {relations.map((relation, index) => {
                  const other = nodes.get(
                    relation.from === selected.slug
                      ? relation.to
                      : relation.from,
                  );
                  return (
                    <div
                      key={`${relation.from}-${relation.to}-${index}`}
                      className="min-w-0 space-y-2 border-b border-border-button pb-2"
                    >
                      <button
                        className="break-words text-left text-sm font-medium hover:text-accent-primary"
                        onClick={() => other && setSelectedSlug(other.slug)}
                      >
                        {other?.name}
                      </button>
                      <p className="break-words text-xs text-text-secondary">
                        {relation.type}
                      </p>
                      {sources(relation.sources)}
                    </div>
                  );
                })}
              </section>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

export function LibraryCompilation({
  path,
  libraryId,
  kind,
}: {
  path: string;
  libraryId: string;
  kind: 'tree' | 'graph';
}) {
  const {
    data: overview,
    isFetching: loading,
    error: requestError,
    refetch,
  } = useQuery({
    queryKey: ['workspace-library-compilation', path],
    queryFn: () => featureRequest<CompilationOverview>(`${path}/library`),
    retry: false,
  });
  const error = requestError ? documentRequestError(requestError) : '';

  if (!overview) {
    return (
      <>
        <FeatureError message={error} />
        <FeatureEmpty
          loading={loading}
          message="暂无全库编译产物。"
          action={
            <Button variant="outline" onClick={() => void refetch()}>
              {w('刷新')}
            </Button>
          }
        />
      </>
    );
  }

  const completed =
    kind === 'tree' ? overview.tree_documents : overview.graph_documents;
  return (
    <div className="min-w-0 space-y-4">
      <FeatureError message={error} />
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border-button p-4">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <div>
            <p className="text-xs text-text-secondary">{w('已编译文档')}</p>
            <p className="mt-1 text-xl font-semibold tabular-nums">
              {completed}{' '}
              <span className="text-sm font-normal text-text-secondary">
                / {overview.indexed_documents}
              </span>
            </p>
          </div>
          {kind === 'tree' ? (
            <>
              <div>
                <p className="text-xs text-text-secondary">{w('知识事实')}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {overview.claims}
                </p>
              </div>
              <div>
                <p className="text-xs text-text-secondary">{w('带证据事实')}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {overview.evidence_claims}
                </p>
              </div>
            </>
          ) : (
            <>
              <div>
                <p className="text-xs text-text-secondary">{w('实体')}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {overview.graph.entities.length}
                </p>
              </div>
              <div>
                <p className="text-xs text-text-secondary">{w('关联关系')}</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {overview.graph.relations.length}
                </p>
              </div>
            </>
          )}
        </div>
        <Button
          variant="outline"
          onClick={() => void refetch()}
          disabled={loading}
        >
          <RefreshCw className={loading ? 'animate-spin' : ''} /> {w('刷新')}
        </Button>
      </div>
      {kind === 'graph' ? (
        <KnowledgeGraph
          graph={overview.graph}
          documents={overview.documents}
          libraryId={libraryId}
        />
      ) : (
        <KnowledgeTree documents={overview.documents} libraryId={libraryId} />
      )}
    </div>
  );
}
