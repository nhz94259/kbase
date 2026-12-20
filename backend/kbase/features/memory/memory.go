// Package memory provides team-isolated durable memory with semantic recall.
package memory

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/core"
	compiler "ragflow/backend/kbase/features/compile"
	"ragflow/backend/kbase/search"
	common "ragflow/internal/ingestion/component/knowledge_compiler/common"
)

const route = "/api/v1/knowledge-workspace/teams/{team_id}/memory"

type Service struct {
	App      *core.App
	Models   *algorithms.ModelClient
	Compiler *compiler.Service
}
type entry struct {
	Text      string    `json:"text"`
	Vector    []float32 `json:"vector"`
	Model     string    `json:"model"`
	Facts     any       `json:"facts,omitempty"`
	UpdatedAt string    `json:"updated_at,omitempty"`
}

func (s *Service) Register(mux *http.ServeMux) {
	s.App.Handle(mux, "POST "+route, s.create)
	s.App.Handle(mux, "GET "+route, s.list)
	s.App.Handle(mux, "POST "+route+"/query", s.query)
	s.App.Handle(mux, "PUT "+route+"/{memory_id}", s.update)
	s.App.Handle(mux, "DELETE "+route+"/{memory_id}", s.remove)
}
func (s *Service) create(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Text    string
		Extract bool
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	value := strings.TrimSpace(body.Text)
	if value == "" || utf8.RuneCountInString(value) > 4000 {
		return nil, core.Fail(422, "记忆内容长度无效")
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	if err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		_, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin", "normal")
		return err
	}); err != nil {
		return nil, err
	}
	id, created := core.ID(), core.Now()
	item, err := s.makeEntry(ctx, team, id, value, body.Extract)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(item)
	if err != nil {
		return nil, err
	}
	err = s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin", "normal"); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "INSERT INTO kbase_go_artifacts(id,team_id,kind,owner_id,payload,created_at) VALUES($1,$2,'memory',$3,$4,$5)", id, team, u.ID, string(raw), created)
		return err
	})
	return core.Row{"id": id, "text": value, "facts": item.Facts, "created_at": created}, err
}
func (s *Service) makeEntry(ctx context.Context, team, id, value string, extract bool) (entry, error) {
	vectors, err := s.Models.Embed(ctx, []string{value})
	if err != nil || len(vectors) != 1 || len(vectors[0]) == 0 {
		return entry{}, core.Fail(503, "记忆向量化失败")
	}
	item := entry{Text: value, Vector: vectors[0], Model: s.Models.EmbeddingModel, UpdatedAt: core.Now()}
	if extract {
		output, err := s.Compiler.Run(ctx, team, team, id, "memory_facts", []common.Chunk{{ID: id, Text: value, Content: value, Vector: vectors[0]}}, len(vectors[0]))
		if err != nil {
			return entry{}, core.Fail(503, err.Error())
		}
		item.Facts = output.Products
	}
	return item, nil
}

func (s *Service) update(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Text    string
		Extract bool
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	value := strings.TrimSpace(body.Text)
	if value == "" || utf8.RuneCountInString(value) > 4000 {
		return nil, core.Fail(422, "记忆内容长度无效")
	}
	ctx, team, id := r.Context(), r.PathValue("team_id"), r.PathValue("memory_id")
	var old core.Row
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin", "normal"); err != nil {
			return err
		}
		var err error
		old, err = core.One(ctx, tx, "SELECT payload,created_at FROM kbase_go_artifacts WHERE id=$1 AND team_id=$2 AND kind='memory'", id, team)
		if err != nil {
			return err
		}
		if old == nil {
			return core.Fail(404, "记忆不存在")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	item, err := s.makeEntry(ctx, team, id, value, body.Extract)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(item)
	if err != nil {
		return nil, err
	}
	err = s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin", "normal"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "UPDATE kbase_go_artifacts SET payload=$1 WHERE id=$2 AND team_id=$3 AND kind='memory' AND payload=$4", string(raw), id, team, old["payload"])
		if err == nil && tag.RowsAffected() == 0 {
			return core.Fail(409, "记忆已被修改，请刷新")
		}
		return err
	})
	return core.Row{"id": id, "text": value, "facts": item.Facts, "created_at": old["created_at"], "updated_at": item.UpdatedAt}, err
}
func (s *Service) remove(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	err = s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, r.PathValue("team_id"), "owner", "admin", "normal"); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, "DELETE FROM kbase_go_artifacts WHERE id=$1 AND team_id=$2 AND kind='memory'", r.PathValue("memory_id"), r.PathValue("team_id"))
		if err == nil && tag.RowsAffected() == 0 {
			return core.Fail(404, "记忆不存在")
		}
		return err
	})
	return core.Row{"deleted": err == nil}, err
}

func (s *Service) read(ctx context.Context, tx pgx.Tx, user, team string) ([]core.Row, error) {
	if _, err := core.RequireTeam(ctx, tx, user, team); err != nil {
		return nil, err
	}
	return core.Rows(ctx, tx, "SELECT id,payload,created_at FROM kbase_go_artifacts WHERE team_id=$1 AND kind='memory' ORDER BY created_at DESC,id DESC LIMIT 1000", team)
}
func (s *Service) list(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	items := []core.Row{}
	err = s.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		rows, err := s.read(r.Context(), tx, u.ID, r.PathValue("team_id"))
		if err != nil {
			return err
		}
		for _, row := range rows {
			var m entry
			if err = json.Unmarshal([]byte(row["payload"].(string)), &m); err != nil {
				return err
			}
			items = append(items, core.Row{"id": row["id"], "text": m.Text, "facts": m.Facts, "created_at": row["created_at"], "updated_at": m.UpdatedAt})
		}
		return nil
	})
	return items, err
}
func (s *Service) Recall(ctx context.Context, user, team, q string) ([]core.Row, error) {
	var rows []core.Row
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error { var err error; rows, err = s.read(ctx, tx, user, team); return err })
	if err != nil {
		return nil, err
	}
	var texts []string
	var vectors [][]float32
	var entries []core.Row
	for _, row := range rows {
		var m entry
		if err = json.Unmarshal([]byte(row["payload"].(string)), &m); err != nil {
			return nil, err
		}
		if m.Model != s.Models.EmbeddingModel {
			continue
		}
		texts = append(texts, m.Text)
		vectors = append(vectors, m.Vector)
		entries = append(entries, core.Row{"id": row["id"], "text": m.Text, "facts": m.Facts, "created_at": row["created_at"], "updated_at": m.UpdatedAt})
	}
	ranked, err := algorithms.Rank(ctx, s.Models, q, vectors, texts, 5)
	if err != nil {
		return nil, core.Fail(503, "记忆检索失败")
	}
	result := []core.Row{}
	for _, hit := range ranked {
		item := entries[hit.Index]
		item["score"] = float64(hit.Score)
		result = append(result, item)
	}
	err = s.App.Tx(ctx, false, func(tx pgx.Tx) error { _, err := core.RequireTeam(ctx, tx, user, team); return err })
	return result, err
}
func (s *Service) query(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body search.Query
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	q, _, err := search.Validate(body)
	if err != nil {
		return nil, err
	}
	return s.Recall(r.Context(), u.ID, r.PathValue("team_id"), q)
}
