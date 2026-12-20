package compile

import (
	"encoding/json"
	"strings"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/core"
)

type libraryEvidence struct {
	ChunkID string `json:"chunk_id"`
	Quote   string `json:"quote"`
	Start   int    `json:"start"`
	End     int    `json:"end"`
}

type libraryClaim struct {
	Name     string            `json:"name"`
	Evidence []libraryEvidence `json:"evidence"`
}

type libraryTree struct {
	ArtifactID string         `json:"artifact_id"`
	Summary    string         `json:"summary"`
	Claims     []libraryClaim `json:"claims"`
}

type libraryDocument struct {
	ID         string       `json:"id"`
	Name       string       `json:"name"`
	ParentPath string       `json:"parent_path"`
	Indexed    bool         `json:"indexed"`
	Tree       *libraryTree `json:"tree,omitempty"`
	GraphID    string       `json:"graph_artifact_id,omitempty"`
}

type graphSource struct {
	DocumentID  string   `json:"document_id"`
	ChunkIDs    []string `json:"source_chunk_ids"`
	Description string   `json:"description"`
}

type graphEntity struct {
	Slug        string        `json:"slug"`
	Name        string        `json:"name"`
	Type        string        `json:"type"`
	Description string        `json:"description"`
	Aliases     []string      `json:"aliases"`
	Weight      int           `json:"weight"`
	Sources     []graphSource `json:"sources"`
}

type graphRelation struct {
	From    string        `json:"from"`
	To      string        `json:"to"`
	Type    string        `json:"type"`
	Sources []graphSource `json:"sources"`
}

type libraryGraph struct {
	Entities         []*graphEntity   `json:"entities"`
	Relations        []*graphRelation `json:"relations"`
	SkippedRelations int              `json:"skipped_relations"`
}

type libraryOverview struct {
	Documents        []*libraryDocument `json:"documents"`
	IndexedDocuments int                `json:"indexed_documents"`
	TreeDocuments    int                `json:"tree_documents"`
	GraphDocuments   int                `json:"graph_documents"`
	Claims           int                `json:"claims"`
	EvidenceClaims   int                `json:"evidence_claims"`
	Graph            libraryGraph       `json:"graph"`
}

// Only deserialize the fields needed by the overview, leaving product vectors out.
type overviewProduct struct {
	Content string
	Meta    struct {
		Kind           string   `json:"kind"`
		Name           string   `json:"name"`
		Description    string   `json:"description"`
		EntityType     string   `json:"entity_type"`
		RelationType   string   `json:"relation_type"`
		From           string   `json:"from"`
		To             string   `json:"to"`
		SourceChunkIDs []string `json:"source_chunk_ids"`
	}
}

type overviewOutput struct {
	Products []overviewProduct
}

func normalizeEntityName(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(value), " "))
}

func aggregateLibrary(rows []core.Row) (libraryOverview, error) {
	result := libraryOverview{
		Documents: []*libraryDocument{},
		Graph:     libraryGraph{Entities: []*graphEntity{}, Relations: []*graphRelation{}},
	}
	documents := make(map[string]*libraryDocument)
	entities := make(map[string]*graphEntity)
	relations := make(map[string]*graphRelation)
	for _, row := range rows {
		id := row["document_id"].(string)
		document := documents[id]
		if document == nil {
			document = &libraryDocument{ID: id, Name: row["name"].(string), ParentPath: row["parent_path"].(string), Indexed: row["indexed"].(bool)}
			documents[id] = document
			result.Documents = append(result.Documents, document)
			if document.Indexed {
				result.IndexedDocuments++
			}
		}
		artifactID, ok := row["artifact_id"].(string)
		if !ok {
			continue
		}
		var output overviewOutput
		if err := json.Unmarshal([]byte(row["payload"].(string)), &output); err != nil {
			return libraryOverview{}, err
		}
		switch row["kind"] {
		case "tree":
			document.Tree = &libraryTree{ArtifactID: artifactID, Claims: []libraryClaim{}}
			result.TreeDocuments++
			for _, product := range output.Products {
				switch product.Meta.Kind {
				case "summary":
					if document.Tree.Summary == "" {
						document.Tree.Summary = product.Content
					}
				case "root":
					document.Tree.Summary = product.Content
				case "claim":
					var claim libraryClaim
					if err := json.Unmarshal([]byte(product.Content), &claim); err != nil {
						return libraryOverview{}, err
					}
					if claim.Name == "" {
						claim.Name = product.Meta.Name
					}
					if claim.Evidence == nil {
						claim.Evidence = []libraryEvidence{}
					}
					document.Tree.Claims = append(document.Tree.Claims, claim)
					result.Claims++
					if len(claim.Evidence) > 0 {
						result.EvidenceClaims++
					}
				}
			}
		case "graph":
			document.GraphID = artifactID
			result.GraphDocuments++
			localEntities := make(map[string]string)
			for _, product := range output.Products {
				meta := product.Meta
				name := normalizeEntityName(meta.Name)
				if meta.Kind != "entity" || name == "" {
					continue
				}
				slug := core.Hash(normalizeEntityName(meta.EntityType) + "\x00" + name)
				if existing, exists := localEntities[name]; exists && existing != slug {
					// A relation endpoint with multiple possible types is ambiguous.
					localEntities[name] = ""
				} else {
					localEntities[name] = slug
				}
				entity := entities[slug]
				if entity == nil {
					entity = &graphEntity{Slug: slug, Name: meta.Name, Type: meta.EntityType, Description: meta.Description, Aliases: []string{}}
					entities[slug] = entity
					result.Graph.Entities = append(result.Graph.Entities, entity)
				}
				entity.Sources = append(entity.Sources, graphSource{DocumentID: id, ChunkIDs: meta.SourceChunkIDs, Description: meta.Description})
				entity.Weight++
			}
			for _, product := range output.Products {
				meta := product.Meta
				if meta.Kind != "relation" {
					continue
				}
				from, to := localEntities[normalizeEntityName(meta.From)], localEntities[normalizeEntityName(meta.To)]
				if from == "" || to == "" {
					result.Graph.SkippedRelations++
					continue
				}
				var detail struct {
					Description string `json:"description"`
					Label       string `json:"relation_label"`
				}
				if err := json.Unmarshal([]byte(product.Content), &detail); err != nil {
					return libraryOverview{}, err
				}
				label := strings.TrimSpace(detail.Label)
				if label == "" {
					label = meta.RelationType
				}
				key := from + "\x00" + to + "\x00" + normalizeEntityName(meta.RelationType) + "\x00" + normalizeEntityName(label)
				relation := relations[key]
				if relation == nil {
					relation = &graphRelation{From: from, To: to, Type: label}
					relations[key] = relation
					result.Graph.Relations = append(result.Graph.Relations, relation)
				}
				relation.Sources = append(relation.Sources, graphSource{DocumentID: id, ChunkIDs: meta.SourceChunkIDs, Description: detail.Description})
			}
		}
	}
	return result, nil
}

func (s *Service) libraryOverview(r *core.Request) (any, error) {
	user, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	var result libraryOverview
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, user.ID, team, library); err != nil {
			return err
		}
		rows, err := core.Rows(ctx, tx, `SELECT d.id AS document_id, COALESCE(d.published_name,d.name) AS name,d.parent_path,
			(d.published_revision IS NOT NULL AND EXISTS (SELECT 1 FROM chunks c WHERE c.document_id=d.id)) AS indexed,
			a.id AS artifact_id,a.kind,a.payload
			FROM documents d LEFT JOIN LATERAL (
				SELECT DISTINCT ON (kind) id,kind,payload FROM kbase_go_artifacts
				WHERE team_id=$1 AND library_id=$2 AND document_id=d.id AND revision=d.published_revision AND kind IN ('tree','graph')
				ORDER BY kind,created_at DESC,id DESC
			) a ON true WHERE d.library_id=$2 ORDER BY d.parent_path, d.name, d.id, a.kind`, team, library)
		if err != nil {
			return err
		}
		result, err = aggregateLibrary(rows)
		return err
	})
	return result, err
}
