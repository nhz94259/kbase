import { w } from '@/locales/workspace-language';
import { LibraryBig } from 'lucide-react';
import { type Library, type Team } from '../shared/model';
import { AgentWorkflows } from './agent-workflows';
import { CompilationPanel } from './compilation';
import { MemoryPanel } from './memory-panel';
import { SourcesPanel } from './sources-panel';
import { McpPanel } from './mcp-panel';
import { ControlClass, FeatureEmpty, FeatureHeading } from './panel';

export type FeatureMode = 'agent' | 'compile' | 'memory' | 'sources' | 'mcp';

export function FeaturePage({
  mode,
  team,
  libraries,
  libraryId,
  compilationDocumentId,
  onLibraryChange,
}: {
  mode: FeatureMode;
  team: Team;
  libraries: Library[];
  libraryId: string;
  compilationDocumentId: string;
  onLibraryChange(id: string): void;
}) {
  const library =
    libraries.find((item) => item.id === libraryId) || libraries[0];
  const root = `/api/v1/knowledge-workspace/teams/${encodeURIComponent(team.id)}`;
  const scope = (
    <label className="flex items-center gap-2 text-sm text-text-secondary">
      <LibraryBig className="size-4" />
      {w('知识库')}
      <select
        className={`max-w-xs ${ControlClass}`}
        value={library?.id || ''}
        onChange={(event) => onLibraryChange(event.target.value)}
      >
        {libraries.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="min-w-0">
      {mode === 'agent' && (
        <AgentWorkflows root={root} team={team} libraries={libraries} />
      )}
      {mode === 'compile' &&
        (library ? (
          <CompilationPanel
            key={`${library.id}:${compilationDocumentId}`}
            library={library}
            initialDocumentId={compilationDocumentId}
            scope={scope}
          />
        ) : (
          <div className="space-y-5">
            <FeatureHeading title="知识编译" actions={scope} />
            <FeatureEmpty message="当前团队暂无文档库。" />
          </div>
        ))}
      {mode === 'memory' && <MemoryPanel root={root} team={team} />}
      {mode === 'sources' && (
        <SourcesPanel
          key={library?.id}
          root={root}
          library={library}
          scope={scope}
        />
      )}
      {mode === 'mcp' && (
        <McpPanel key={library?.id} library={library} scope={scope} />
      )}
    </section>
  );
}
