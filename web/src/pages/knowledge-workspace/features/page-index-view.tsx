import { w } from '@/locales/workspace-language';
import { readRows, text, type Row } from './api';

type IndexEntry = {
  name: string;
  kind: string;
  description: string;
  evidence: Row[];
};

function indexEntry(product: Row): IndexEntry {
  const meta = (product.Meta || {}) as Row;
  let evidence: Row[] = [];
  try {
    evidence = readRows(JSON.parse(text(product.Content)).evidence);
  } catch {
    // Previously generated products may have no structured evidence payload.
  }
  return {
    name: text(meta.name),
    kind: text(meta.entity_type),
    description: text(meta.description),
    evidence,
  };
}

function IndexedClaim({ claim }: { claim: IndexEntry }) {
  return (
    <article className="space-y-2 border-b border-border-button py-3 last:border-b-0">
      <h4 className="text-sm font-medium break-words">{claim.name}</h4>
      <p className="text-sm leading-6 break-words text-text-secondary">
        {claim.description}
      </p>
      {claim.evidence.map((evidence, index) => (
        <blockquote
          key={index}
          className="border-l-2 border-accent-primary/40 pl-3 text-xs leading-6 break-words text-text-secondary"
        >
          <span className="mr-2 font-medium">{w('原文证据')}</span>
          {text(evidence.quote)}
        </blockquote>
      ))}
    </article>
  );
}

export function PageIndexView({ products }: { products: Row[] }) {
  const entries = products
    .filter((product) => (product.Meta as Row | undefined)?.kind === 'entity')
    .map(indexEntry)
    .filter((entry) => entry.name);
  const titles = entries.filter((entry) => entry.kind === 'title');
  const claims = entries.filter((entry) => entry.kind === 'claim');
  const names = new Set(entries.map((entry) => entry.name));
  const titleNames = new Set(titles.map((entry) => entry.name));
  const parents = new Map<string, string>();
  for (const product of products) {
    const meta = (product.Meta || {}) as Row;
    const from = text(meta.from);
    const to = text(meta.to);
    if (
      meta.kind === 'relation' &&
      meta.relation_type === 'include' &&
      titleNames.has(from) &&
      names.has(to) &&
      from !== to &&
      !parents.has(to)
    ) {
      parents.set(to, from);
    }
  }
  function depth(name: string) {
    const seen = new Set([name]);
    let parent = parents.get(name);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      parent = parents.get(parent);
    }
    return Math.min(seen.size - 1, 3);
  }
  const unassigned = claims.filter((claim) => !parents.has(claim.name));
  return (
    <div className="space-y-4">
      {titles.map((title) => (
        <details
          key={title.name}
          open
          style={{ marginLeft: depth(title.name) * 12 }}
          className="min-w-0 rounded-lg border border-border-button px-4 py-3"
        >
          <summary className="break-words text-sm font-semibold">
            {title.name}
          </summary>
          {title.description && (
            <p className="mt-2 text-sm leading-6 break-words text-text-secondary">
              {title.description}
            </p>
          )}
          {claims
            .filter((claim) => parents.get(claim.name) === title.name)
            .map((claim) => (
              <IndexedClaim key={claim.name} claim={claim} />
            ))}
        </details>
      ))}
      {!!unassigned.length && (
        <section className="rounded-lg border border-border-button px-4 py-3">
          <h3 className="text-sm font-medium">{w('未归类事实')}</h3>
          {unassigned.map((claim) => (
            <IndexedClaim key={claim.name} claim={claim} />
          ))}
        </section>
      )}
    </div>
  );
}
