// Package ingestion contains durable Go indexing work for the KBase schema.
package ingestion

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/core"
	"time"
)

func Epoch() float64 { return float64(time.Now().UnixNano()) / 1e9 }
func Schedule(ctx context.Context, tx pgx.Tx, library, model string, ids []string) (int64, error) {
	where := "library_id=$4 AND size>0 AND progress_msg<>'等待填写正文'"
	priority := 0
	args := []any{priority, Epoch(), core.Now(), library}
	if ids != nil {
		where += " AND id=ANY($5) AND (ingestion_status IN ('UNSTART','CREATED','FAILED','STOPPED') OR (ingestion_status='COMPLETED' AND EXISTS(SELECT 1 FROM chunks WHERE document_id=documents.id AND embedding_model<>$6)))"
		args = append(args, ids, model)
	} else {
		args[0] = -10
		where += " AND ingestion_status NOT IN ('SCHEDULED','RUNNING')"
	}
	tag, err := tx.Exec(ctx, `UPDATE documents SET ingestion_status='SCHEDULED',progress=0,progress_msg='等待解析',queue_priority=$1,queued_at=$2,retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,updated_at=$3 WHERE `+where, args...)
	return tag.RowsAffected(), err
}
func Reset(ctx context.Context, tx pgx.Tx, id string, queued bool) error {
	if _, err := tx.Exec(ctx, "DELETE FROM parsed_documents WHERE document_id=$1", id); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "DELETE FROM embedding_checkpoints WHERE document_id=$1", id); err != nil {
		return err
	}
	status, message := "UNSTART", "等待填写正文"
	if queued {
		status, message = "SCHEDULED", "等待解析"
	}
	_, err := tx.Exec(ctx, `UPDATE documents SET ingestion_status=$1,progress=0,progress_msg=$2,queue_priority=10,queued_at=$3,retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,index_target_model=NULL,ingestion_stage='parse' WHERE id=$4`, status, message, Epoch(), id)
	return err
}

type task struct {
	ID, Library, Name, File, Lease, Stage string
	Revision                              int
	Retries                               int
}

func (w *Worker) claim(ctx context.Context) (*task, error) {
	var result *task
	err := w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		now := Epoch()
		if _, err := tx.Exec(ctx, `UPDATE documents SET ingestion_status='SCHEDULED',lease_token=NULL,lease_until=NULL,progress_msg='任务领取已过期，等待恢复',retry_at=0 WHERE ingestion_status='RUNNING' AND (lease_until IS NULL OR lease_until<=$1)`, now); err != nil {
			return err
		}
		row := tx.QueryRow(ctx, `SELECT id,library_id,name,source_path,revision,retry_count,ingestion_stage FROM documents WHERE ingestion_status='SCHEDULED' AND retry_at<=$1 ORDER BY queue_priority DESC,queued_at,id LIMIT 1`, now)
		var t task
		if err := row.Scan(&t.ID, &t.Library, &t.Name, &t.File, &t.Revision, &t.Retries, &t.Stage); err != nil {
			if err == pgx.ErrNoRows {
				return nil
			}
			return err
		}
		t.Lease = core.ID()
		_, err := tx.Exec(ctx, `UPDATE documents SET ingestion_status='RUNNING',progress=0.05,progress_msg='正在解析文件',lease_token=$1,lease_until=$2,updated_at=$3,index_target_model=$4 WHERE id=$5`, t.Lease, now+w.leaseSeconds, core.Now(), w.Models.EmbeddingModel, t.ID)
		if err == nil {
			result = &t
		}
		return err
	})
	return result, err
}
func owns(ctx context.Context, tx pgx.Tx, t *task) error {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM documents WHERE id=$1 AND revision=$2 AND lease_token=$3 AND ingestion_status='RUNNING' AND lease_until>$4)`, t.ID, t.Revision, t.Lease, Epoch()).Scan(&ok)
	if err != nil {
		return err
	}
	if !ok {
		return fmt.Errorf("文档任务状态已变更")
	}
	return nil
}
