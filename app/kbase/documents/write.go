package documents

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/core"
	"ragflow/app/kbase/ingestion"
)

func (s *Service) registerWrites(mux *http.ServeMux) {
	s.App.Handle(mux, "POST "+libraryRoute+"/documents", s.upload)
	s.App.Handle(mux, "POST "+libraryRoute+"/documents/markdown", s.createMarkdown)
	s.App.Handle(mux, "PUT "+documentRoute+"/markdown", s.updateMarkdown)
	s.App.Handle(mux, "POST "+libraryRoute+"/documents/parse", s.schedule)
	s.App.Handle(mux, "POST "+libraryRoute+"/documents/reindex", s.reindex)
	s.App.Handle(mux, "POST "+libraryRoute+"/groups", s.createGroup)
}
func parentPath(value string) (string, error) {
	if value == "" {
		return "", nil
	}
	value = strings.ReplaceAll(value, "\\", "/")
	segments := strings.Split(value, "/")
	if utf8.RuneCountInString(value) > 1024 || strings.Contains(segments[0], ":") {
		return "", core.Fail(400, "文件夹相对路径无效")
	}
	for _, seg := range segments {
		if seg == "" || seg == "." || seg == ".." || utf8.RuneCountInString(seg) > 255 {
			return "", core.Fail(400, "文件夹相对路径无效")
		}
		for _, ch := range seg {
			if ch < 32 {
				return "", core.Fail(400, "文件夹相对路径无效")
			}
		}
	}
	return value, nil
}
func filename(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || value == "." || value == ".." || strings.ContainsAny(value, "/\\") || utf8.RuneCountInString(value) > 255 {
		return "", core.Fail(400, "文件名无效")
	}
	for _, ch := range value {
		if ch < 32 {
			return "", core.Fail(400, "文件名无效")
		}
	}
	switch strings.ToLower(filepath.Ext(value)) {
	case ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".html", ".htm", ".pdf", ".docx", ".xlsx", ".pptx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff":
		return value, nil
	}
	return "", core.Fail(400, "暂不支持该文件类型")
}
func markdownName(title string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" || title == "." || title == ".." {
		return "", core.Fail(400, "请输入有效的文档标题")
	}
	if strings.HasSuffix(strings.ToLower(title), ".md") {
		title = title[:len(title)-3]
	}
	return filename(title + ".md")
}
func groupExists(r *core.Request, tx pgx.Tx, parent string) (bool, error) {
	if parent == "" {
		return true, nil
	}
	var found bool
	err := tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM document_groups WHERE library_id=$1 AND(path=$2 OR starts_with(path,$2||'/'))) OR EXISTS(SELECT 1 FROM documents WHERE library_id=$1 AND(parent_path=$2 OR starts_with(parent_path,$2||'/')))`, r.PathValue("library_id"), parent).Scan(&found)
	return found, err
}
func requireGroup(r *core.Request, tx pgx.Tx, parent string) error {
	found, err := groupExists(r, tx, parent)
	if err != nil {
		return err
	}
	if !found {
		return core.Fail(404, "所选分组不存在")
	}
	return nil
}
func createSource(dir, suffix string, source io.Reader, limit int64) (name, digest string, size int64, err error) {
	if err = os.MkdirAll(dir, 0700); err != nil {
		return
	}
	name = core.ID() + suffix
	path := filepath.Join(dir, name)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return name, "", 0, err
	}
	hash := sha256.New()
	size, err = io.Copy(io.MultiWriter(f, hash), io.LimitReader(source, limit+1))
	closeErr := f.Close()
	if err == nil {
		err = closeErr
	}
	if err == nil && size > limit {
		err = core.Fail(413, "文件大小超出限制")
	}
	if err != nil {
		os.Remove(path)
		return
	}
	digest = hex.EncodeToString(hash.Sum(nil))
	return
}
func (s *Service) upload(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	if err = r.App.Tx(ctx, false, func(tx pgx.Tx) error { _, err := access(r, tx, u, true); return err }); err != nil {
		return nil, err
	}
	r.Body = http.MaxBytesReader(r.Writer, r.Body, 101<<20)
	if err = r.ParseMultipartForm(2 << 20); err != nil {
		return nil, core.Fail(400, "无法解析上传文件")
	}
	defer r.MultipartForm.RemoveAll()
	f, header, err := r.FormFile("file")
	if err != nil {
		return nil, core.Fail(422, "请选择文件")
	}
	defer f.Close()
	name, err := filename(header.Filename)
	if err != nil {
		return nil, err
	}
	parent, err := parentPath(r.FormValue("parent_path"))
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(r.App.DataDir, "files")
	source, digest, size, err := createSource(dir, strings.ToLower(filepath.Ext(name)), f, 100<<20)
	if err != nil {
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			os.Remove(filepath.Join(dir, source))
		}
	}()
	if size == 0 {
		return nil, core.Fail(400, "不能导入空文件")
	}
	contentType := header.Header.Get("Content-Type")
	if contentType == "" || contentType == "application/octet-stream" {
		if detected := mime.TypeByExtension(strings.ToLower(filepath.Ext(name))); detected != "" {
			contentType = detected
		}
	}
	id := core.ID()
	var result core.Row
	published := false
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		existing, err := core.One(ctx, tx, "SELECT * FROM documents WHERE library_id=$1 AND parent_path=$2 AND name=$3", library, parent, name)
		if err != nil {
			return err
		}
		timestamp := core.Now()
		if existing != nil {
			id = existing["id"].(string)
			if existing["sha256"] == digest {
				_, err = ingestion.Schedule(ctx, tx, library, s.EmbeddingModel, []string{id})
				if err != nil {
					return err
				}
			} else {
				if r.FormValue("replace_existing") != "true" {
					return core.Fail(409, "该文档库的相同文件夹下已有同名文件，请明确选择替换或修改文件名")
				}
				collab, err := core.One(ctx, tx, "SELECT 1 FROM document_collaboration WHERE document_id=$1", id)
				if err != nil {
					return err
				}
				if num(existing["authored"]) != 0 || collab != nil {
					return core.Fail(409, "在线或协同文档请通过编辑器更新")
				}
				_, err = tx.Exec(ctx, "UPDATE documents SET size=$1,source_path=$2,sha256=$3,revision=revision+1,updated_at=$4,content_updated_at=$4,content_updated_by=$6,content_update_source='user' WHERE id=$5", size, source, digest, timestamp, id, u.ID)
				if err != nil {
					return err
				}
				if err = ingestion.Reset(ctx, tx, id, true); err != nil {
					return err
				}
				published = true
			}
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO documents(id,library_id,name,parent_path,size,mime_type,source_path,sha256,ingestion_status,progress,progress_msg,created_at,updated_at,queued_at,content_updated_at,content_updated_by,content_update_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'SCHEDULED',0,'等待解析',$9,$9,$10,$9,$11,'user')`, id, library, name, parent, size, contentType, source, digest, timestamp, ingestion.Epoch(), u.ID)
			if err != nil {
				return err
			}
			published = true
		}
		if _, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", timestamp, library); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT * FROM documents WHERE id=$1", id)
		if err == nil {
			result = Data(row)
		}
		return err
	})
	if err == nil && published {
		keep = true
	}
	return []core.Row{result}, err
}
func (s *Service) createMarkdown(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Title  string
		Parent string `json:"parent_path"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	name, err := markdownName(body.Title)
	if err != nil {
		return nil, err
	}
	parent, err := parentPath(body.Parent)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	dir := filepath.Join(r.App.DataDir, "files")
	source, digest, _, err := createSource(dir, ".md", strings.NewReader(""), 0)
	if err != nil {
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			os.Remove(filepath.Join(dir, source))
		}
	}()
	id := core.ID()
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		if err := requireGroup(r, tx, parent); err != nil {
			return err
		}
		existing, err := core.One(ctx, tx, "SELECT id FROM documents WHERE library_id=$1 AND parent_path=$2 AND name=$3", library, parent, name)
		if err != nil {
			return err
		}
		if existing != nil {
			return core.Fail(409, "该分组下已有同名文档")
		}
		now := core.Now()
		_, err = tx.Exec(ctx, `INSERT INTO documents(id,library_id,name,parent_path,size,mime_type,source_path,sha256,ingestion_status,progress_msg,authored,revision,created_at,updated_at,content_updated_at,content_updated_by,content_update_source) VALUES($1,$2,$3,$4,0,'text/markdown',$5,$6,'UNSTART','等待填写正文',1,1,$7,$7,$7,$8,'user')`, id, library, name, parent, source, digest, now, u.ID)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", now, library); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT * FROM documents WHERE id=$1", id)
		if err == nil {
			result = Data(row)
		}
		return err
	})
	keep = err == nil
	return result, err
}
func (s *Service) updateMarkdown(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Title, Content string
		Revision       *int64
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Revision == nil {
		return nil, core.Fail(422, "文档版本无效")
	}
	team := r.Header.Get("X-Knowledge-Workspace-Team")
	if team == "" {
		return nil, core.Fail(403, "请先选择要访问的团队")
	}
	return s.SaveRevision(r.Context(), u.ID, team, r.PathValue("library_id"), r.PathValue("document_id"), body.Title, body.Content, *body.Revision, false)
}

func (s *Service) SaveRevision(ctx context.Context, user, team, libraryID, documentID, title, content string, revision int64, collaborative bool) (core.Row, error) {
	if revision < 0 || utf8.RuneCountInString(content) > 1000000 {
		return nil, core.Fail(422, "文档长度或版本无效")
	}
	dir := filepath.Join(s.App.DataDir, "files")
	var source string
	keep := false
	defer func() {
		if !keep && source != "" {
			os.Remove(filepath.Join(dir, source))
		}
	}()
	var result core.Row
	err := s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, user, team, libraryID, "owner", "admin", "normal"); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT * FROM documents WHERE library_id=$1 AND id=$2", libraryID, documentID)
		if err != nil {
			return err
		}
		if row == nil {
			return core.Fail(404, "文档不存在")
		}
		id, library := row["id"], row["library_id"]
		if !Editable(row) {
			return core.Fail(400, "此文件格式或大小不支持在线文本编辑")
		}
		collab, err := core.One(ctx, tx, "SELECT 1 FROM document_collaboration WHERE document_id=$1", id)
		if err != nil {
			return err
		}
		if collab != nil && !collaborative {
			return core.Fail(409, "此文档已启用协同写作，请通过协同编辑保存")
		}
		if num(row["revision"]) != revision {
			return core.Fail(409, "文档已被更新，请重新打开后再编辑")
		}
		name := row["name"].(string)
		if num(row["authored"]) != 0 {
			name, err = markdownName(title)
			if err != nil {
				return err
			}
		} else if title != name {
			return core.Fail(400, "导入文件的名称不可在正文编辑器中修改")
		}
		exists, err := core.One(ctx, tx, "SELECT id FROM documents WHERE library_id=$1 AND parent_path=$2 AND name=$3 AND id<>$4", library, row["parent_path"], name, id)
		if err != nil {
			return err
		}
		if exists != nil {
			return core.Fail(409, "该分组下已有同名文档")
		}
		digest := core.Hash(content)
		if digest == row["sha256"] && name == row["name"] {
			result = Data(row)
			return nil
		}
		var size int64
		source, digest, size, err = createSource(dir, strings.ToLower(filepath.Ext(name)), strings.NewReader(content), 4000000)
		if err != nil {
			return err
		}
		// Capture the created path even if a later SQL operation fails.
		now := core.Now()
		queued := strings.TrimSpace(content) != ""
		if _, err = tx.Exec(ctx, "UPDATE documents SET name=$1,size=$2,source_path=$3,sha256=$4,revision=revision+1,updated_at=$5,content_updated_at=$5,content_updated_by=$7,content_update_source='user' WHERE id=$6", name, size, source, digest, now, id, user); err != nil {
			os.Remove(filepath.Join(dir, source))
			return err
		}
		if err = resetContentIndex(ctx, tx, id.(string), queued); err != nil {
			os.Remove(filepath.Join(dir, source))
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", now, library); err != nil {
			return err
		}
		row, err = core.One(ctx, tx, "SELECT * FROM documents WHERE id=$1", id)
		if err == nil {
			result = Data(row)
		}
		return err
	})
	keep = err == nil
	return result, err
}
func resetContentIndex(ctx context.Context, tx pgx.Tx, id string, queued bool) error {
	if !queued {
		if _, err := tx.Exec(ctx, "DELETE FROM chunks WHERE document_id=$1", id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM images WHERE document_id=$1", id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "UPDATE documents SET chunk_count=0,image_count=0,published_revision=NULL,published_name=NULL WHERE id=$1", id); err != nil {
			return err
		}
	}
	return ingestion.Reset(ctx, tx, id, queued)
}

func (s *Service) createGroup(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Name   string
		Parent string `json:"parent_path"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || strings.ContainsAny(name, "/\\") {
		return nil, core.Fail(400, "请输入有效的分组名称")
	}
	parent, err := parentPath(body.Parent)
	if err != nil {
		return nil, err
	}
	path := name
	if parent != "" {
		path = parent + "/" + name
	}
	path, err = parentPath(path)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		if err := requireGroup(r, tx, parent); err != nil {
			return err
		}
		found, err := groupExists(r, tx, path)
		if err != nil {
			return err
		}
		if found {
			return core.Fail(409, "该位置已有同名分组")
		}
		if _, err = tx.Exec(ctx, "INSERT INTO document_groups(library_id,path,created_at) VALUES($1,$2,$3)", library, path, core.Now()); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", core.Now(), library)
		return err
	})
	return core.Row{"path": path}, err
}
func (s *Service) schedule(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	var body struct {
		DocumentIDs []string `json:"document_ids"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if len(body.DocumentIDs) == 0 || len(body.DocumentIDs) > 1000 {
		return nil, core.Fail(422, "文档数量无效")
	}
	set := map[string]bool{}
	ids := []string{}
	for _, id := range body.DocumentIDs {
		if !set[id] {
			set[id] = true
			ids = append(ids, id)
		}
	}
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		var count int
		if err := tx.QueryRow(ctx, "SELECT COUNT(*) FROM documents WHERE library_id=$1 AND id=ANY($2)", library, ids).Scan(&count); err != nil {
			return err
		}
		if count != len(ids) {
			return core.Fail(403, "所选文档不属于该文档库")
		}
		_, err := ingestion.Schedule(ctx, tx, library, s.EmbeddingModel, ids)
		return err
	})
	return core.Row{"success_count": len(ids)}, err
}
func (s *Service) reindex(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var count int64
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		var err error
		count, err = ingestion.Schedule(r.Context(), tx, r.PathValue("library_id"), s.EmbeddingModel, nil)
		return err
	})
	return core.Row{"scheduled_count": count}, err
}
