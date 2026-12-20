// Package documents owns the existing KBase document and directory API.
package documents

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
	"ragflow/app/kbase/core"
)

const libraryRoute = "/api/v1/datasets/{library_id}"
const documentRoute = libraryRoute + "/documents/{document_id}"

type Service struct {
	App            *core.App
	EmbeddingModel string
}

func (s *Service) Register(mux *http.ServeMux) {
	s.App.Handle(mux, "GET "+libraryRoute+"/documents", s.list)
	s.App.Handle(mux, "GET "+documentRoute+"/chunks", s.chunks)
	s.App.Handle(mux, "GET "+documentRoute+"/markdown", s.markdown)
	s.App.Handle(mux, "GET "+documentRoute, s.download)
	s.App.Handle(mux, "GET /api/v1/knowledge-workspace/images/{image_id}", s.image)
	s.App.Handle(mux, "GET "+libraryRoute+"/indexing", s.indexing)
	s.App.Handle(mux, "GET /api/v1/knowledge-workspace/teams/{team_id}/indexing", s.listIndexTasks)
	s.registerDiscussion(mux)
	s.registerWrites(mux)
	s.registerDirectory(mux)
	s.registerHistory(mux)
}
func access(r *core.Request, tx pgx.Tx, u core.User, write bool) (core.Row, error) {
	team := r.Header.Get("X-Knowledge-Workspace-Team")
	if team == "" {
		return nil, core.Fail(403, "请先选择要访问的团队")
	}
	var roles []string
	if write {
		roles = []string{"owner", "admin", "normal"}
	}
	return core.RequireLibrary(r.Context(), tx, u.ID, team, r.PathValue("library_id"), roles...)
}
func document(r *core.Request, tx pgx.Tx) (core.Row, error) {
	row, err := core.One(r.Context(), tx, "SELECT * FROM documents WHERE library_id=$1 AND id=$2", r.PathValue("library_id"), r.PathValue("document_id"))
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, core.Fail(404, "文档不存在")
	}
	return row, nil
}
func num(v any) int64 {
	switch n := v.(type) {
	case int64:
		return n
	case int32:
		return int64(n)
	case int:
		return int64(n)
	}
	return 0
}
func Editable(row core.Row) bool {
	if num(row["authored"]) != 0 {
		return true
	}
	switch strings.ToLower(filepath.Ext(row["name"].(string))) {
	case ".txt", ".md", ".markdown", ".csv", ".tsv", ".json":
		return num(row["size"]) <= 4000000
	}
	return false
}
func Data(row core.Row) core.Row {
	authored := num(row["authored"]) != 0
	source := "local"
	if authored {
		source = "authored"
	}
	return core.Row{"id": row["id"], "dataset_id": row["library_id"], "name": row["name"], "location": row["parent_path"], "parent_path": row["parent_path"], "size": row["size"], "type": row["mime_type"], "suffix": strings.TrimPrefix(strings.ToLower(filepath.Ext(row["name"].(string))), "."), "thumbnail": "", "source_type": source, "authored": authored, "text_editable": Editable(row), "revision": row["revision"], "published_revision": row["published_revision"], "index_target_model": row["index_target_model"], "ingestion_stage": row["ingestion_stage"], "retry_count": row["retry_count"], "retry_at": row["retry_at"], "create_date": row["created_at"], "update_date": row["updated_at"], "created_at": row["created_at"], "updated_at": row["updated_at"], "ingestion_status": row["ingestion_status"], "progress": row["progress"], "progress_msg": row["progress_msg"], "chunk_count": row["chunk_count"], "image_count": row["image_count"]}
}
func pagination(r *core.Request) (int, int, error) {
	page, size := 1, 30
	var err error
	if value := r.URL.Query().Get("page"); value != "" {
		page, err = strconv.Atoi(value)
		if err != nil || page < 1 || page > 100000000 {
			return 0, 0, core.Fail(422, "页码无效")
		}
	}
	if value := r.URL.Query().Get("page_size"); value != "" {
		size, err = strconv.Atoi(value)
		if err != nil || size < 1 || size > 1000 {
			return 0, 0, core.Fail(422, "分页大小无效")
		}
	}
	return page, size, nil
}
func (s *Service) list(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	page, size, err := pagination(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	var result core.Row
	query := r.URL.Query()
	ids := append(query["ids"], query["ids[]"]...)
	if id := query.Get("id"); id != "" {
		ids = append(ids, id)
	}
	if len(ids) > 1000 {
		return nil, core.Fail(400, "文档编号过多")
	}
	keyword := strings.TrimSpace(query.Get("keywords"))
	if utf8.RuneCountInString(keyword) > 1024 {
		return nil, core.Fail(422, "关键词过长")
	}
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		where := " WHERE library_id=$1"
		args := []any{library}
		if len(ids) > 0 {
			args = append(args, ids)
			where += " AND id=ANY($" + strconv.Itoa(len(args)) + ")"
		}
		if keyword != "" {
			args = append(args, keyword)
			placeholder := "$" + strconv.Itoa(len(args))
			where += " AND (strpos(lower(name),lower(" + placeholder + "))>0 OR strpos(lower(parent_path),lower(" + placeholder + "))>0)"
		}
		var total int64
		if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM documents"+where, args...).Scan(&total); err != nil {
			return err
		}
		args = append(args, size, (page-1)*size)
		rows, err := core.Rows(ctx, tx, "SELECT * FROM documents"+where+" ORDER BY created_at DESC,id LIMIT $"+strconv.Itoa(len(args)-1)+" OFFSET $"+strconv.Itoa(len(args)), args...)
		if err != nil {
			return err
		}
		docs := make([]core.Row, 0, len(rows))
		for _, row := range rows {
			docs = append(docs, Data(row))
		}
		summary, err := core.One(ctx, tx, `SELECT COUNT(*) AS total,COALESCE(SUM(CASE WHEN published_revision IS NOT NULL AND EXISTS(SELECT 1 FROM chunks c WHERE c.document_id=documents.id AND c.embedding_model=$1) THEN 1 ELSE 0 END),0) AS indexed,COALESCE(SUM(CASE WHEN ingestion_status IN ('CREATED','SCHEDULED','RUNNING','STOPPING') THEN 1 ELSE 0 END),0) AS active,COALESCE(SUM(CASE WHEN ingestion_status IN ('FAILED','STOPPED') THEN 1 ELSE 0 END),0) AS failed,COALESCE(SUM(image_count),0) AS images FROM documents WHERE library_id=$2`, s.EmbeddingModel, library)
		if err != nil {
			return err
		}
		groups, err := core.Rows(ctx, tx, "SELECT path FROM document_groups WHERE library_id=$1 ORDER BY path", library)
		if err != nil {
			return err
		}
		groupNames := make([]string, 0, len(groups))
		for _, g := range groups {
			groupNames = append(groupNames, g["path"].(string))
		}
		parents, err := core.Rows(ctx, tx, "SELECT path FROM document_groups WHERE library_id=$1 UNION SELECT parent_path AS path FROM documents WHERE library_id=$1 AND parent_path<>''", library)
		if err != nil {
			return err
		}
		pathSet := map[string]bool{}
		for _, row := range parents {
			parts := strings.Split(row["path"].(string), "/")
			for i := 1; i <= len(parts); i++ {
				pathSet[strings.Join(parts[:i], "/")] = true
			}
		}
		paths := make([]string, 0, len(pathSet))
		for path := range pathSet {
			paths = append(paths, path)
		}
		sort.Strings(paths)
		orderRows, err := core.Rows(ctx, tx, "SELECT node_id,position FROM directory_order WHERE library_id=$1", library)
		if err != nil {
			return err
		}
		order := map[string]any{}
		for _, row := range orderRows {
			order[row["node_id"].(string)] = row["position"]
		}
		result = core.Row{"docs": docs, "groups": groupNames, "directory_paths": paths, "directory_order": order, "total": total, "has_active_tasks": num(summary["active"]) > 0, "summary": summary}
		return nil
	})
	return result, err
}
func (s *Service) chunks(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	page, size, err := pagination(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	id := r.PathValue("document_id")
	var result core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		var count int64
		if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM chunks WHERE document_id=$1", id).Scan(&count); err != nil {
			return err
		}
		rows, err := core.Rows(ctx, tx, "SELECT id,content,page,positions,image_refs FROM chunks WHERE document_id=$1 ORDER BY ordinal LIMIT $2 OFFSET $3", id, size, (page-1)*size)
		if err != nil {
			return err
		}
		items := make([]core.Row, 0, len(rows))
		for _, row := range rows {
			var refs []map[string]any
			if err = json.Unmarshal([]byte(row["image_refs"].(string)), &refs); err != nil {
				return err
			}
			imageID := ""
			if len(refs) > 0 {
				imageID, _ = refs[0]["image_id"].(string)
			}
			items = append(items, core.Row{"chunk_id": row["id"], "content": row["content"], "page": row["page"], "positions": json.RawMessage(row["positions"].(string)), "image_refs": refs, "image_id": imageID})
		}
		result = core.Row{"chunks": items, "total": count}
		return nil
	})
	return result, err
}
func resource(dir, filename string) (*os.File, error) {
	root, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return nil, core.Fail(404, "资源不存在")
	}
	name, err := filepath.EvalSymlinks(filepath.Join(root, filename))
	if err != nil {
		return nil, core.Fail(404, "资源不存在")
	}
	relative, err := filepath.Rel(root, name)
	if err != nil || relative == ".." || strings.HasPrefix(relative, "../") {
		return nil, core.Fail(404, "资源不存在")
	}
	file, err := os.Open(name)
	if err != nil {
		return nil, core.Fail(404, "资源不存在")
	}
	return file, nil
}
func decodeText(raw []byte) (string, error) {
	if len(raw) >= 3 && string(raw[:3]) == "\xef\xbb\xbf" {
		raw = raw[3:]
	}
	var text string
	if utf8.Valid(raw) {
		text = string(raw)
	} else {
		var reader io.Reader
		if len(raw) >= 2 && (string(raw[:2]) == "\xff\xfe" || string(raw[:2]) == "\xfe\xff") {
			reader = transform.NewReader(strings.NewReader(string(raw)), unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder())
		} else {
			reader = transform.NewReader(strings.NewReader(string(raw)), simplifiedchinese.GB18030.NewDecoder())
		}
		decoded, err := io.ReadAll(reader)
		if err != nil {
			return "", err
		}
		text = string(decoded)
	}
	if strings.ContainsRune(text, 0) {
		return "", core.Fail(400, "无法读取文件文本编码")
	}
	return text, nil
}

// Published reads the immutable currently published document body inside a transaction.
func (s *Service) Published(row core.Row) (core.Row, error) {
	if !Editable(row) {
		return nil, core.Fail(400, "此文件格式或大小不支持在线文本编辑")
	}
	f, err := resource(filepath.Join(s.App.DataDir, "files"), row["source_path"].(string))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 4000001))
	if err != nil {
		return nil, err
	}
	if len(raw) > 4000000 {
		return nil, core.Fail(400, "文档正文超出限制")
	}
	value, err := decodeText(raw)
	if err != nil {
		return nil, err
	}
	if utf8.RuneCountInString(value) > 1000000 {
		return nil, core.Fail(400, "文档正文超出 100 万字符")
	}
	title := row["name"].(string)
	if num(row["authored"]) != 0 {
		title = strings.TrimSuffix(title, ".md")
	}
	return core.Row{"title": title, "content": value, "revision": row["revision"]}, nil
}
func (s *Service) markdown(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var result core.Row
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		row, err := document(r, tx)
		if err != nil {
			return err
		}
		result, err = s.Published(row)
		return err
	})
	return result, err
}
func (s *Service) download(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var file *os.File
	var row core.Row
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		var err error
		row, err = document(r, tx)
		if err != nil {
			return err
		}
		file, err = resource(filepath.Join(r.App.DataDir, "files"), row["source_path"].(string))
		return err
	})
	if err != nil {
		if file != nil {
			file.Close()
		}
		return nil, err
	}
	return core.File{File: file, Name: row["name"].(string), Mime: row["mime_type"].(string), Attachment: true}, nil
}
func (s *Service) image(r *core.Request) (any, error) {
	var user core.User
	var err error
	token := strings.HasPrefix(core.Token(r), "kb_")
	var hash string
	if token {
		hash, err = core.LibraryTokenHash(r)
	} else {
		user, err = core.CurrentUser(r)
	}
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	var row core.Row
	var file *os.File
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		var err error
		row, err = core.One(ctx, tx, "SELECT i.*,d.library_id FROM images i JOIN documents d ON d.id=i.document_id WHERE i.id=$1", r.PathValue("image_id"))
		if err != nil {
			return err
		}
		if token {
			lib, err := core.RequireLibraryToken(ctx, tx, hash, "", "")
			if err != nil {
				return err
			}
			if row == nil || row["library_id"] != lib["id"] {
				return core.Fail(404, "图片不存在")
			}
		} else {
			if row == nil {
				return core.Fail(404, "图片不存在")
			}
			if _, err := core.RequireLibrary(ctx, tx, user.ID, r.Header.Get("X-Knowledge-Workspace-Team"), row["library_id"].(string)); err != nil {
				return err
			}
		}
		file, err = resource(filepath.Join(r.App.DataDir, "images"), row["file_path"].(string))
		return err
	})
	if err != nil {
		if file != nil {
			file.Close()
		}
		return nil, err
	}
	return core.File{File: file, Name: filepath.Base(file.Name()), Mime: row["mime_type"].(string)}, nil
}
func (s *Service) indexing(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var result core.Row
	ts := float64(time.Now().UnixNano()) / 1e9
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, false); err != nil {
			return err
		}
		var err error
		result, err = core.One(r.Context(), tx, `SELECT COUNT(*) AS total,COUNT(CASE WHEN ingestion_status='SCHEDULED' AND retry_at<=$1 THEN 1 END) AS queued,COUNT(CASE WHEN ingestion_status='SCHEDULED' AND retry_at>$1 THEN 1 END) AS retrying,COUNT(CASE WHEN ingestion_status='RUNNING' THEN 1 END) AS running,COUNT(CASE WHEN ingestion_status='FAILED' THEN 1 END) AS failed,COUNT(CASE WHEN published_revision IS NOT NULL THEN 1 END) AS indexed,MIN(CASE WHEN ingestion_status='SCHEDULED' THEN queued_at END) AS oldest FROM documents WHERE library_id=$2`, ts, r.PathValue("library_id"))
		if err != nil {
			return err
		}
		oldest, _ := result["oldest"].(float64)
		delete(result, "oldest")
		result["oldest_wait_seconds"] = float64(0)
		if oldest > 0 {
			result["oldest_wait_seconds"] = max(0, ts-oldest)
		}
		return nil
	})
	return result, err
}
