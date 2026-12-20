package documents

import (
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/core"
	"ragflow/app/kbase/ingestion"
)

const historyRoute = documentRoute + "/history"
const revisionRoute = historyRoute + "/{revision}"

func (s *Service) registerHistory(mux *http.ServeMux) {
	s.App.Handle(mux, "GET "+historyRoute, s.history)
	s.App.Handle(mux, "GET "+revisionRoute, s.historyDetail)
	s.App.Handle(mux, "GET "+revisionRoute+"/download", s.historyDownload)
	s.App.Handle(mux, "PATCH "+revisionRoute, s.labelHistory)
	s.App.Handle(mux, "POST "+revisionRoute+"/restore", s.restoreHistory)
}

func historyRevision(r *core.Request, tx pgx.Tx) (core.Row, error) {
	revision, err := strconv.ParseInt(r.PathValue("revision"), 10, 32)
	if err != nil || revision < 0 {
		return nil, core.Fail(422, "历史版本无效")
	}
	row, err := core.One(r.Context(), tx, "SELECT * FROM document_revisions WHERE document_id=$1 AND revision=$2", r.PathValue("document_id"), revision)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, core.Fail(404, "历史版本不存在")
	}
	return row, nil
}

func historyData(row core.Row) core.Row {
	return core.Row{
		"revision": row["revision"], "name": row["name"], "size": row["size"],
		"mime_type": row["mime_type"], "updated_at": row["updated_at"],
		"operator_name": row["operator_name"], "update_source": row["update_source"],
		"published": row["published"], "label": row["label"], "text_editable": Editable(row),
	}
}

func (s *Service) history(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var result core.Row
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		doc, err := document(r, tx)
		if err != nil {
			return err
		}
		rows, err := core.Rows(r.Context(), tx, "SELECT * FROM document_revisions WHERE document_id=$1 ORDER BY revision DESC", doc["id"])
		if err != nil {
			return err
		}
		items := make([]core.Row, 0, len(rows))
		for _, row := range rows {
			items = append(items, historyData(row))
		}
		result = core.Row{"current_revision": doc["revision"], "records": items}
		return nil
	})
	return result, err
}

func (s *Service) historyDetail(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var result core.Row
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		row, err := historyRevision(r, tx)
		if err != nil {
			return err
		}
		result = historyData(row)
		if Editable(row) {
			body, err := s.Published(row)
			if err != nil {
				return err
			}
			result["content"] = body["content"]
		}
		return nil
	})
	return result, err
}

func (s *Service) historyDownload(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var result core.File
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		row, err := historyRevision(r, tx)
		if err != nil {
			return err
		}
		file, err := resource(filepath.Join(r.App.DataDir, "files"), row["source_path"].(string))
		if err != nil {
			return err
		}
		result = core.File{File: file, Name: row["name"].(string), Mime: row["mime_type"].(string), Attachment: true}
		return nil
	})
	if err != nil && result.File != nil {
		result.File.Close()
	}
	return result, err
}

func (s *Service) labelHistory(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct{ Label string }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	label := strings.TrimSpace(body.Label)
	if label == "" || utf8.RuneCountInString(label) > 120 {
		return nil, core.Fail(422, "版本名称不能为空且不能超过120个字符")
	}
	var result core.Row
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		row, err := historyRevision(r, tx)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(r.Context(), "UPDATE document_revisions SET label=$1 WHERE document_id=$2 AND revision=$3", label, row["document_id"], row["revision"]); err != nil {
			return err
		}
		row["label"] = label
		result = historyData(row)
		return nil
	})
	return result, err
}

func (s *Service) restoreHistory(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		CurrentRevision *int64 `json:"current_revision"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.CurrentRevision == nil || *body.CurrentRevision < 0 {
		return nil, core.Fail(422, "当前文档版本无效")
	}
	ctx := r.Context()
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		doc, err := document(r, tx)
		if err != nil {
			return err
		}
		if num(doc["revision"]) != *body.CurrentRevision {
			return core.Fail(409, "文档已被更新，请刷新历史记录后重试")
		}
		row, err := historyRevision(r, tx)
		if err != nil {
			return err
		}
		if num(doc["revision"]) == num(row["revision"]) {
			return core.Fail(409, "该记录已是当前版本")
		}
		id := doc["id"].(string)
		active, err := core.One(ctx, tx, "SELECT 1 FROM collaboration_presence WHERE document_id=$1 AND expires_at>$2 LIMIT 1", id, ingestion.Epoch())
		if err != nil {
			return err
		}
		if active != nil {
			return core.Fail(409, "文档正在协同编辑，请结束编辑后恢复")
		}
		duplicate, err := core.One(ctx, tx, "SELECT 1 FROM documents WHERE library_id=$1 AND parent_path=$2 AND name=$3 AND id<>$4", doc["library_id"], doc["parent_path"], row["name"], id)
		if err != nil {
			return err
		}
		if duplicate != nil {
			return core.Fail(409, "该分组下已有同名文档")
		}
		file, err := resource(filepath.Join(s.App.DataDir, "files"), row["source_path"].(string))
		if err != nil {
			return err
		}
		file.Close()
		queued := num(row["size"]) > 0
		if Editable(row) {
			published, err := s.Published(row)
			if err != nil {
				return err
			}
			queued = strings.TrimSpace(published["content"].(string)) != ""
		}

		// The old draft uses an independent CRDT state. Once no editor holds a
		// valid lease, discard that state so a future editor starts at restored content.
		for _, table := range []string{"document_collaboration", "collaboration_events", "collaboration_presence"} {
			if _, err = tx.Exec(ctx, "DELETE FROM "+table+" WHERE document_id=$1", id); err != nil {
				return err
			}
		}
		now := core.Now()
		if _, err = tx.Exec(ctx, `UPDATE documents SET name=$1,size=$2,source_path=$3,sha256=$4,mime_type=$5,
			authored=$6,revision=revision+1,updated_at=$7,content_updated_at=$7,content_updated_by=$8,content_update_source='user'
			WHERE id=$9`, row["name"], row["size"], row["source_path"], row["sha256"], row["mime_type"], row["authored"], now, u.ID, id); err != nil {
			return err
		}
		if err = resetContentIndex(ctx, tx, id, queued); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", now, doc["library_id"]); err != nil {
			return err
		}
		doc, err = document(r, tx)
		if err == nil {
			result = Data(doc)
		}
		return err
	})
	return result, err
}
