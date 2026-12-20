// Package search implements KBase's library-token and authorized query contracts.
package search

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/core"
)

type Query struct {
	DatasetIDs []string `json:"dataset_ids"`
	Query      string   `json:"query"`
	TopK       *int     `json:"top_k"`
}

type Service struct {
	App            *core.App
	Models         algorithms.Model
	EmbeddingModel string
}

type Hit struct {
	ID           string           `json:"id"`
	ChunkID      string           `json:"chunk_id,omitempty"`
	Rank         int              `json:"rank,omitempty"`
	DocumentID   string           `json:"document_id"`
	DocumentName string           `json:"document_name"`
	LibraryID    string           `json:"library_id"`
	LibraryName  string           `json:"library_name"`
	Snippet      string           `json:"snippet"`
	Score        float64          `json:"score"`
	Page         *int             `json:"page,omitempty"`
	Positions    json.RawMessage  `json:"positions,omitempty"`
	ImageRefs    []map[string]any `json:"image_refs,omitempty"`
	ImageID      any              `json:"image_id,omitempty"`
	Image        any              `json:"image,omitempty"`
}

func (s *Service) Register(mux *http.ServeMux) {
	s.App.Handle(mux, "POST /api/v1/knowledge-workspace/teams/{team_id}/query", s.query)
}

func Validate(body Query) (string, int, error) {
	q := strings.TrimSpace(body.Query)
	if q == "" || utf8.RuneCountInString(q) > 500 {
		return "", 0, core.Fail(400, "查询内容必须包含 1 至 500 个字符")
	}
	top := 5
	if body.TopK != nil {
		top = *body.TopK
	}
	if top < 1 || top > algorithms.CandidateLimit {
		return "", 0, core.Fail(422, "查询结果数量超出范围")
	}
	return q, top, nil
}

func Libraries(ctx context.Context, tx pgx.Tx, user, team string, ids []string) ([]core.Row, error) {
	if len(ids) == 0 {
		return nil, core.Fail(400, "请选择一个或多个不同的文档库")
	}
	seen := map[string]bool{}
	rows := make([]core.Row, 0, len(ids))
	for _, id := range ids {
		if seen[id] {
			return nil, core.Fail(400, "请选择一个或多个不同的文档库")
		}
		seen[id] = true
		row, err := core.RequireLibrary(ctx, tx, user, team, id)
		if err != nil {
			return nil, err
		}
		rows = append(rows, core.Row{"id": id, "name": row["name"]})
	}
	return rows, nil
}

func readRows(ctx context.Context, tx pgx.Tx, ids []string) ([]core.Row, error) {
	return core.Rows(ctx, tx, `SELECT c.id,c.document_id,c.content,c.page,c.positions,c.image_refs,c.embedding,c.embedding_dim,c.embedding_model,COALESCE(d.published_name,d.name) AS document_name,d.library_id,l.name AS library_name FROM chunks c JOIN documents d ON d.id=c.document_id JOIN libraries l ON l.id=d.library_id WHERE d.published_revision IS NOT NULL AND d.library_id=ANY($1) ORDER BY l.id,d.id,c.ordinal,c.id`, ids)
}
func integer(value any) (int, error) {
	switch v := value.(type) {
	case int16:
		return int(v), nil
	case int32:
		return int(v), nil
	case int64:
		return int(v), nil
	case int:
		return v, nil
	}
	return 0, fmt.Errorf("expected integer, received %T", value)
}
func (s *Service) Retrieve(ctx context.Context, q string, rows []core.Row, top int) ([]Hit, error) {
	embeddings := make([][]float32, len(rows))
	texts := make([]string, len(rows))
	for i, row := range rows {
		if row["embedding_model"] != s.EmbeddingModel {
			return nil, core.Fail(409, "所选文档使用了不同的向量模型，请重新解析后再进行评测")
		}
		dim, err := integer(row["embedding_dim"])
		raw, ok := row["embedding"].([]byte)
		if err != nil || !ok || dim < 1 || len(raw) != 4*dim {
			return nil, core.Fail(409, "索引向量与当前模型不兼容，请重新解析文档")
		}
		vector := make([]float32, dim)
		for j := range vector {
			vector[j] = math.Float32frombits(binary.LittleEndian.Uint32(raw[j*4 : j*4+4]))
			if math.IsNaN(float64(vector[j])) || math.IsInf(float64(vector[j]), 0) {
				return nil, core.Fail(409, "索引中存在无效向量，请重新解析文档")
			}
		}
		embeddings[i] = vector
		texts[i] = row["content"].(string)
	}
	ranked, err := algorithms.Rank(ctx, s.Models, q, embeddings, texts, top)
	if err != nil {
		return nil, core.Fail(503, "模型或索引不可用: "+err.Error())
	}
	hits := make([]Hit, 0, len(ranked))
	for rank, item := range ranked {
		row := rows[item.Index]
		h := Hit{ID: row["id"].(string), ChunkID: row["id"].(string), Rank: rank + 1, DocumentID: row["document_id"].(string), DocumentName: row["document_name"].(string), LibraryID: row["library_id"].(string), LibraryName: row["library_name"].(string), Snippet: row["content"].(string), Score: float64(item.Score)}
		if row["page"] != nil {
			page, err := integer(row["page"])
			if err != nil {
				return nil, err
			}
			h.Page = &page
		}
		if position, ok := row["positions"].(string); ok && position != "" {
			h.Positions = json.RawMessage(position)
		}
		if refs, ok := row["image_refs"].(string); ok && refs != "" {
			if err = json.Unmarshal([]byte(refs), &h.ImageRefs); err != nil {
				return nil, err
			}
			if len(h.ImageRefs) > 0 {
				h.ImageID = h.ImageRefs[0]["image_id"]
				h.Image = h.ImageRefs[0]["caption"]
				if h.Image == nil || h.Image == "" {
					h.Image = "关联图片"
				}
			}
		}
		hits = append(hits, h)
	}
	return hits, nil
}
func VisibleHits(ctx context.Context, tx pgx.Tx, ids []string, hits []Hit) error {
	if len(hits) == 0 {
		return nil
	}
	chunks := make([]string, len(hits))
	for i, hit := range hits {
		chunks[i] = hit.ID
	}
	var count int
	err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chunks c JOIN documents d ON d.id=c.document_id WHERE c.id=ANY($1) AND d.library_id=ANY($2) AND d.published_revision IS NOT NULL`, chunks, ids).Scan(&count)
	if err != nil {
		return err
	}
	if count != len(chunks) {
		return core.Fail(409, "查询期间文档发生变化，请重新查询")
	}
	return nil
}

func (s *Service) ForUser(ctx context.Context, user, team string, body Query) (string, []core.Row, []Hit, error) {
	q, top, err := Validate(body)
	if err != nil {
		return "", nil, nil, err
	}
	var libraries, rows []core.Row
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireTeamAccess(ctx, tx, user, team); err != nil {
			return err
		}
		var err error
		libraries, err = Libraries(ctx, tx, user, team, body.DatasetIDs)
		if err != nil {
			return err
		}
		rows, err = readRows(ctx, tx, body.DatasetIDs)
		return err
	})
	if err != nil {
		return "", nil, nil, err
	}
	hits, err := s.Retrieve(ctx, q, rows, top)
	return q, libraries, hits, err
}

// ForToken retrieves only the library associated with an authenticated token.
// Recheck the hash on each call and before results leave the server.
func (s *Service) ForToken(ctx context.Context, hash, team, library, query string, top int, documentIDs []string) (core.Row, []Hit, error) {
	var metadata core.Row
	var rows []core.Row
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		var err error
		metadata, err = core.RequireLibraryToken(ctx, tx, hash, team, library)
		if err != nil {
			return err
		}
		library = metadata["id"].(string)
		if len(documentIDs) > 0 {
			var count int
			if err = tx.QueryRow(ctx, "SELECT COUNT(*) FROM documents WHERE id=ANY($1) AND library_id=$2", documentIDs, library).Scan(&count); err != nil {
				return err
			}
			if count != len(documentIDs) {
				return core.Fail(403, "无权访问所选文档")
			}
		}
		rows, err = readRows(ctx, tx, []string{library})
		if err == nil && len(documentIDs) > 0 {
			allowed := make(map[string]bool, len(documentIDs))
			for _, id := range documentIDs {
				allowed[id] = true
			}
			selected := make([]core.Row, 0, len(rows))
			for _, row := range rows {
				if allowed[row["document_id"].(string)] {
					selected = append(selected, row)
				}
			}
			rows = selected
		}
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	hits, err := s.Retrieve(ctx, query, rows, top)
	if err != nil {
		return nil, nil, err
	}
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibraryToken(ctx, tx, hash, team, library); err != nil {
			return err
		}
		return VisibleHits(ctx, tx, []string{library}, hits)
	})
	if err != nil {
		return nil, nil, err
	}
	return metadata, hits, nil
}

func (s *Service) query(r *core.Request) (any, error) {
	hash, err := core.LibraryTokenHash(r)
	if err != nil {
		return nil, err
	}
	var body Query
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	q, top, err := Validate(body)
	if err != nil {
		return nil, err
	}
	if len(body.DatasetIDs) != 1 {
		return nil, core.Fail(400, "每个知识库 Token 只能查询一个知识库")
	}
	team := r.PathValue("team_id")
	metadata, hits, err := s.ForToken(r.Context(), hash, team, body.DatasetIDs[0], q, top, nil)
	if err != nil {
		return nil, err
	}
	for i := range hits {
		hits[i].Rank = i + 1
		hits[i].ChunkID = hits[i].ID
	}
	return core.Row{"query": q, "team_id": team, "libraries": []core.Row{{"id": metadata["id"], "name": metadata["name"]}}, "results": hits, "top_k": top}, nil
}
