package evaluation

import (
	"context"
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"net/http"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/search"
)

type Service struct{ Search *search.Service }

func (s *Service) Register(mux *http.ServeMux) {
	app := s.Search.App
	app.Handle(mux, "POST /api/v1/knowledge-workspace/teams/{team_id}/evaluations", s.run)
	app.Handle(mux, "GET /api/v1/knowledge-workspace/teams/{team_id}/evaluations", s.list)
	app.Handle(mux, "PATCH /api/v1/knowledge-workspace/teams/{team_id}/evaluations/{record_id}", s.save)
}

func record(row core.Row, teamName any) (core.Row, error) {
	var libraries, results json.RawMessage
	if err := json.Unmarshal([]byte(row["libraries"].(string)), &libraries); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(row["results"].(string)), &results); err != nil {
		return nil, err
	}
	return core.Row{"id": row["id"], "created_at": row["created_at"], "team_id": row["team_id"], "team_name": teamName, "libraries": libraries, "query": row["query"], "results": results, "saved": row["saved"] == int32(1) || row["saved"] == int64(1)}, nil
}
func visible(ctx context.Context, tx pgx.Tx, row core.Row) bool {
	var ids []string
	var hits []search.Hit
	if json.Unmarshal([]byte(row["dataset_ids"].(string)), &ids) != nil || json.Unmarshal([]byte(row["results"].(string)), &hits) != nil {
		return false
	}
	if _, err := search.Libraries(ctx, tx, row["user_id"].(string), row["team_id"].(string), ids); err != nil {
		return false
	}
	docs := map[string]bool{}
	for _, hit := range hits {
		docs[hit.DocumentID] = true
	}
	docIDs := make([]string, 0, len(docs))
	for id := range docs {
		docIDs = append(docIDs, id)
	}
	var count int
	return tx.QueryRow(ctx, "SELECT COUNT(*) FROM documents WHERE id=ANY($1) AND library_id=ANY($2)", docIDs, ids).Scan(&count) == nil && count == len(docs)
}
func (s *Service) run(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body search.Query
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	body.TopK = nil
	ctx := r.Context()
	team := r.PathValue("team_id")
	q, libraries, hits, err := s.Search.ForUser(ctx, u.ID, team, body)
	if err != nil {
		return nil, err
	}
	id, created := core.ID(), core.Now()
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		metadata, err := core.RequireTeamAccess(ctx, tx, u.ID, team)
		if err != nil {
			return err
		}
		if _, err = search.Libraries(ctx, tx, u.ID, team, body.DatasetIDs); err != nil {
			return err
		}
		if err = search.VisibleHits(ctx, tx, body.DatasetIDs, hits); err != nil {
			return err
		}
		datasets, _ := json.Marshal(body.DatasetIDs)
		libs, _ := json.Marshal(libraries)
		values, err := json.Marshal(hits)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO evaluations(id,user_id,team_id,query,dataset_ids,libraries,results,saved,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,0,$8)`, id, u.ID, team, q, string(datasets), string(libs), string(values), created)
		if err != nil {
			return err
		}
		result = core.Row{"id": id, "team_id": team, "team_name": metadata["name"], "query": q, "libraries": libraries, "results": hits, "created_at": created, "saved": false}
		return nil
	})
	return result, err
}
func (s *Service) list(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	result := []core.Row{}
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		metadata, err := core.RequireTeamAccess(ctx, tx, u.ID, team)
		if err != nil {
			return err
		}
		rows, err := core.Rows(ctx, tx, `SELECT * FROM evaluations WHERE team_id=$1 AND user_id=$2 AND saved=1 ORDER BY created_at DESC,id DESC`, team, u.ID)
		if err != nil {
			return err
		}
		for _, row := range rows {
			if visible(ctx, tx, row) {
				entry, err := record(row, metadata["name"])
				if err != nil {
					return err
				}
				result = append(result, entry)
			}
		}
		return nil
	})
	return result, err
}
func (s *Service) save(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	id := r.PathValue("record_id")
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		metadata, err := core.RequireTeamAccess(ctx, tx, u.ID, team)
		if err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT * FROM evaluations WHERE id=$1 AND user_id=$2 AND team_id=$3", id, u.ID, team)
		if err != nil {
			return err
		}
		if row == nil || !visible(ctx, tx, row) {
			return core.Fail(404, "评测记录不存在或已不可访问")
		}
		if _, err = tx.Exec(ctx, "UPDATE evaluations SET saved=1 WHERE id=$1 AND user_id=$2 AND team_id=$3", id, u.ID, team); err != nil {
			return err
		}
		row["saved"] = int32(1)
		result, err = record(row, metadata["name"])
		return err
	})
	return result, err
}
