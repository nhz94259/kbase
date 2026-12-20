package documents

import (
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/core"
)

var indexTaskStates = []string{"pending", "queued", "parsing", "embedding", "retrying", "published", "failed", "stopping", "stopped"}

// The same visibility rule as the library list includes explicit library-only members.
// Status reflects the durable queue; the published revision can still serve while a new one is pending.
const indexTaskScope = `WITH tasks AS (
    SELECT d.id, d.library_id, l.name AS library_name, d.name, d.parent_path,
        d.revision, d.published_revision, d.ingestion_stage, d.ingestion_status,
        d.progress, d.progress_msg, d.chunk_count, d.queued_at, d.retry_at, d.retry_count,
        d.updated_at, d.content_updated_at, d.content_update_source, d.content_updated_by,
        u.nickname AS operator_name,
        CASE
            WHEN d.ingestion_status='SCHEDULED' AND d.retry_at>$3 THEN 'retrying'
            WHEN d.ingestion_status IN ('CREATED','SCHEDULED') THEN 'queued'
            WHEN d.ingestion_status='RUNNING' AND d.ingestion_stage='embed' THEN 'embedding'
            WHEN d.ingestion_status='RUNNING' THEN 'parsing'
            WHEN d.ingestion_status='COMPLETED' AND d.published_revision IS NOT NULL THEN 'published'
            WHEN d.ingestion_status='FAILED' THEN 'failed'
            WHEN d.ingestion_status='STOPPING' THEN 'stopping'
            WHEN d.ingestion_status='STOPPED' THEN 'stopped'
            ELSE 'pending'
        END AS state
    FROM documents d
    JOIN libraries l ON l.id=d.library_id
    LEFT JOIN users u ON u.id=d.content_updated_by
    WHERE l.team_id=$1 AND (
        EXISTS (SELECT 1 FROM members m WHERE m.team_id=l.team_id AND m.user_id=$2)
        OR EXISTS (SELECT 1 FROM library_members lm WHERE lm.library_id=l.id AND lm.user_id=$2)
    ) AND ($4='' OR l.id=$4)
    AND ($5='' OR strpos(lower(d.name),lower($5))>0 OR strpos(lower(d.parent_path),lower($5))>0)
)`

func (s *Service) listIndexTasks(r *core.Request) (any, error) {
	user, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	page, size, err := pagination(r)
	if err != nil {
		return nil, err
	}
	values := r.URL.Query()
	team := r.PathValue("team_id")
	library := values.Get("library_id")
	state := values.Get("state")
	keyword := strings.TrimSpace(values.Get("keywords"))
	if utf8.RuneCountInString(keyword) > 1024 {
		return nil, core.Fail(422, "关键词过长")
	}
	counts := make(map[string]int64, len(indexTaskStates))
	for _, name := range indexTaskStates {
		counts[name] = 0
	}
	if _, ok := counts[state]; state != "" && !ok {
		return nil, core.Fail(422, "索引任务状态无效")
	}
	ctx := r.Context()
	now := float64(time.Now().UnixNano()) / 1e9
	args := []any{team, user.ID, now, library, keyword}
	var result core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireTeamAccess(ctx, tx, user.ID, team); err != nil {
			return err
		}
		if library != "" {
			if _, err := core.RequireLibrary(ctx, tx, user.ID, team, library); err != nil {
				return err
			}
		}
		rows, err := core.Rows(ctx, tx, indexTaskScope+` SELECT state, COUNT(*) AS count FROM tasks GROUP BY state`, args...)
		if err != nil {
			return err
		}
		var total int64
		for _, row := range rows {
			count := num(row["count"])
			counts[row["state"].(string)] = count
			total += count
		}
		filtered := total
		if state != "" {
			filtered = counts[state]
		}
		tasks, err := core.Rows(ctx, tx, indexTaskScope+` SELECT * FROM tasks WHERE ($6='' OR state=$6)
            ORDER BY CASE WHEN state IN ('queued','parsing','embedding','retrying','stopping') THEN 0
                WHEN state IN ('failed','stopped','pending') THEN 1 ELSE 2 END,
                updated_at DESC, id LIMIT $7 OFFSET $8`, append(args, state, size, (page-1)*size)...)
		if err != nil {
			return err
		}
		result = core.Row{"tasks": tasks, "total": filtered, "summary": core.Row{"total": total, "counts": counts}}
		return nil
	})
	return result, err
}
