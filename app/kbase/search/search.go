// Package search implements KBase's library-token and authorized query contracts.
package search

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/algorithms"
	"ragflow/app/kbase/core"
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

type recallScope struct {
	libraries []string
	documents []string
}

// All dense and lexical input is restricted at the database boundary, including
// MCP's optional document filter. Both lists are derived from authorized IDs.
const publishedScope = ` FROM chunks c JOIN documents d ON d.id=c.document_id JOIN libraries l ON l.id=d.library_id
	WHERE d.published_revision IS NOT NULL AND d.library_id=ANY($1::text[])
	AND ($2::text[] IS NULL OR d.id=ANY($2::text[]))`

func readRows(ctx context.Context, tx pgx.Tx, scope *recallScope, vector []float32, model string) ([]core.Row, error) {
	return core.Rows(ctx, tx, `SELECT c.id,c.document_id,c.content,c.page,c.positions,c.image_refs,c.embedding_dim,c.embedding_model,
		COALESCE(d.published_name,d.name) AS document_name,d.library_id,l.name AS library_name,
		CASE WHEN c.embedding_model=$4 AND c.embedding_dim=$5 THEN -(c.embedding <#> $3::real[]::vector) END AS dense_score,
		vector_norm(c.embedding) AS vector_norm`+publishedScope+` ORDER BY l.id,d.id,c.ordinal,c.id`,
		scope.libraries, scope.documents, vector, model, len(vector))
}

// refinedDense uses pgvector's exact inner product to narrow the corpus, and
// re-scores candidates whose error intervals may cross the Top 50 cutoff using
// the original Go float32 accumulation. Stable ties and candidate IDs match the
// previous implementation even for nearly identical vectors.
func refinedDense(ctx context.Context, tx pgx.Tx, scope *recallScope, rows []core.Row, vector []float32, model string) ([]float32, error) {
	var squaredNorm float64
	for _, v := range vector {
		squaredNorm += float64(v) * float64(v)
	}
	queryNorm := math.Sqrt(squaredNorm)
	scores := make([]float64, len(rows))
	bounds := make([]float64, len(rows))
	for i, row := range rows {
		if row["embedding_model"] != model {
			return nil, core.Fail(409, "所选文档使用了不同的向量模型，请重新解析后再进行评测")
		}
		dim, err := integer(row["embedding_dim"])
		if err != nil || dim != len(vector) {
			return nil, core.Fail(409, "索引向量与当前模型不兼容，请重新解析文档")
		}
		score, ok := row["dense_score"].(float64)
		norm, validNorm := row["vector_norm"].(float64)
		if !ok || !validNorm || math.IsNaN(score) || math.IsInf(score, 0) || math.IsNaN(norm) || math.IsInf(norm, 0) {
			return nil, core.Fail(409, "索引中存在无效向量，请重新解析文档")
		}
		scores[i] = score
		// For float32 multiplication and sequential accumulation the difference
		// between either result and the true inner product is bounded by a
		// small multiple of dimension * unit-roundoff * ||q|| * ||v||.
		// The factor of eight conservatively covers both implementations.
		bounds[i] = 8 * float64(dim) * math.Ldexp(1, -24) * queryNorm * norm
	}
	shortlist := algorithms.DenseShortlist(scores, bounds)
	dense := make([]float32, len(rows))
	for i := range dense {
		dense[i] = float32(math.Inf(-1))
	}
	if len(shortlist) == 0 {
		return dense, nil
	}
	ids := make([]string, 0, len(shortlist))
	indexes := make(map[string]int, len(shortlist))
	for _, i := range shortlist {
		id := rows[i]["id"].(string)
		ids = append(ids, id)
		indexes[id] = i
	}
	result, err := tx.Query(ctx, "SELECT c.id,c.embedding::real[]"+publishedScope+" AND c.id=ANY($3::text[])", scope.libraries, scope.documents, ids)
	if err != nil {
		return nil, err
	}
	defer result.Close()
	for result.Next() {
		var id string
		var embedding []float32
		if err = result.Scan(&id, &embedding); err != nil {
			return nil, err
		}
		i, ok := indexes[id]
		if !ok {
			return nil, fmt.Errorf("unexpected pgvector candidate")
		}
		dense[i], err = algorithms.Dot(vector, embedding)
		if err != nil {
			return nil, core.Fail(409, "索引向量与当前模型不兼容，请重新解析文档")
		}
		delete(indexes, id)
	}
	if err = result.Err(); err != nil {
		return nil, err
	}
	if len(indexes) != 0 {
		return nil, fmt.Errorf("incomplete pgvector shortlist")
	}
	return dense, nil
}

// Do not hold a database transaction during either model call. Authorization
// and index compatibility are checked before embedding, then the corpus,
// pgvector scores and refined candidates share one repeatable-read snapshot.
func (s *Service) retrieve(ctx context.Context, q string, scope *recallScope, top int, authorize func(pgx.Tx) error) ([]Hit, error) {
	var count, mismatches int
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if err := authorize(tx); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "SELECT COUNT(*),COUNT(*) FILTER (WHERE c.embedding_model<>$3)"+publishedScope,
			scope.libraries, scope.documents, s.EmbeddingModel).Scan(&count, &mismatches)
	})
	if err != nil {
		return nil, err
	}
	if mismatches != 0 {
		return nil, core.Fail(409, "所选文档使用了不同的向量模型，请重新解析后再进行评测")
	}
	if count == 0 {
		return []Hit{}, nil
	}
	vector, err := algorithms.QueryVector(ctx, s.Models, q)
	if err != nil {
		return nil, core.Fail(503, "模型或索引不可用: "+err.Error())
	}
	var rows []core.Row
	var dense []float32
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if err := authorize(tx); err != nil {
			return err
		}
		var err error
		rows, err = readRows(ctx, tx, scope, vector, s.EmbeddingModel)
		if err != nil {
			return err
		}
		dense, err = refinedDense(ctx, tx, scope, rows, vector, s.EmbeddingModel)
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.rankRows(ctx, q, rows, dense, top)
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
func (s *Service) rankRows(ctx context.Context, q string, rows []core.Row, dense []float32, top int) ([]Hit, error) {
	texts := make([]string, len(rows))
	for i, row := range rows {
		texts[i] = row["content"].(string)
	}
	ranked, err := algorithms.RankDense(ctx, s.Models, q, dense, texts, top)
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
	scope := &recallScope{libraries: body.DatasetIDs}
	var libraries []core.Row
	authorize := func(tx pgx.Tx) error {
		if _, err := core.RequireTeamAccess(ctx, tx, user, team); err != nil {
			return err
		}
		var err error
		libraries, err = Libraries(ctx, tx, user, team, body.DatasetIDs)
		return err
	}
	hits, err := s.retrieve(ctx, q, scope, top, authorize)
	if err != nil {
		return "", nil, nil, err
	}
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if err := authorize(tx); err != nil {
			return err
		}
		return VisibleHits(ctx, tx, scope.libraries, hits)
	})
	return q, libraries, hits, err
}

// ForToken retrieves only the library associated with an authenticated token.
// Recheck the hash on each call and before results leave the server.
func (s *Service) ForToken(ctx context.Context, hash, team, library, query string, top int, documentIDs []string) (core.Row, []Hit, error) {
	var metadata core.Row
	scope := &recallScope{}
	if len(documentIDs) > 0 {
		scope.documents = documentIDs
	}
	authorize := func(tx pgx.Tx) error {
		var err error
		metadata, err = core.RequireLibraryToken(ctx, tx, hash, team, library)
		if err != nil {
			return err
		}
		library = metadata["id"].(string)
		scope.libraries = []string{library}
		if len(documentIDs) > 0 {
			var count int
			if err = tx.QueryRow(ctx, "SELECT COUNT(*) FROM documents WHERE id=ANY($1) AND library_id=$2", documentIDs, library).Scan(&count); err != nil {
				return err
			}
			if count != len(documentIDs) {
				return core.Fail(403, "无权访问所选文档")
			}
		}
		return nil
	}
	hits, err := s.retrieve(ctx, query, scope, top, authorize)
	if err != nil {
		return nil, nil, err
	}
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if err := authorize(tx); err != nil {
			return err
		}
		return VisibleHits(ctx, tx, scope.libraries, hits)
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
