package documents

import (
	"github.com/jackc/pgx/v5"
	"net/http"
	"path"
	"ragflow/backend/kbase/core"
	"strings"
	"unicode/utf8"
)

func (s *Service) registerDirectory(mux *http.ServeMux) {
	s.App.Handle(mux, "PATCH "+libraryRoute+"/groups", s.updateGroup)
	s.App.Handle(mux, "PATCH "+documentRoute+"/location", s.moveDocument)
	s.App.Handle(mux, "PATCH "+libraryRoute+"/directory/move", s.moveNode)
}
func parentOf(value string) string {
	if index := strings.LastIndex(value, "/"); index >= 0 {
		return value[:index]
	}
	return ""
}
func relocateGroup(r *core.Request, tx pgx.Tx, old, name, parent string) (string, error) {
	if old == "" || name == "" || strings.ContainsAny(name, "/\\") {
		return "", core.Fail(400, "请输入有效的分组名称")
	}
	target := name
	if parent != "" {
		target = parent + "/" + name
	}
	target, err := parentPath(target)
	if err != nil {
		return "", err
	}
	if err = requireGroup(r, tx, old); err != nil {
		return "", err
	}
	if err = requireGroup(r, tx, parent); err != nil {
		return "", err
	}
	if target == old {
		return old, nil
	}
	if parent == old || strings.HasPrefix(parent, old+"/") {
		return "", core.Fail(400, "不能将分组移动到自身或子分组")
	}
	exists, err := groupExists(r, tx, target)
	if err != nil {
		return "", err
	}
	if exists {
		return "", core.Fail(409, "目标位置已有同名分组")
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	previous := parentOf(old)
	if previous != "" && previous != parent {
		if _, err = tx.Exec(ctx, "INSERT INTO document_groups(library_id,path,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", library, previous, core.Now()); err != nil {
			return "", err
		}
	}
	for _, pair := range [][2]string{{"document_groups", "path"}, {"documents", "parent_path"}} {
		column := pair[1]
		query := "UPDATE " + pair[0] + " SET " + column + "=$1||substr(" + column + ",$2) WHERE library_id=$3 AND (" + column + "=$4 OR starts_with(" + column + ",$4||'/'))"
		if _, err = tx.Exec(ctx, query, target, utf8.RuneCountInString(old)+1, library, old); err != nil {
			return "", err
		}
	}
	if _, err = tx.Exec(ctx, "INSERT INTO document_groups(library_id,path,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", library, target, core.Now()); err != nil {
		return "", err
	}
	oldKey, newKey := "g:"+old, "g:"+target
	if _, err = tx.Exec(ctx, "UPDATE directory_order SET node_id=$1||substr(node_id,$2) WHERE library_id=$3 AND (node_id=$4 OR starts_with(node_id,$4||'/'))", newKey, utf8.RuneCountInString(oldKey)+1, library, oldKey); err != nil {
		return "", err
	}
	if previous != parent {
		_, err = tx.Exec(ctx, "DELETE FROM directory_order WHERE library_id=$1 AND node_id=$2", library, newKey)
	}
	return target, err
}
func relocateDocument(r *core.Request, tx pgx.Tx, id, parent string) (core.Row, error) {
	ctx := r.Context()
	library := r.PathValue("library_id")
	row, err := core.One(ctx, tx, "SELECT * FROM documents WHERE id=$1 AND library_id=$2", id, library)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, core.Fail(404, "文档不存在")
	}
	if err = requireGroup(r, tx, parent); err != nil {
		return nil, err
	}
	exists, err := core.One(ctx, tx, "SELECT id FROM documents WHERE library_id=$1 AND parent_path=$2 AND name=$3 AND id<>$4", library, parent, row["name"], id)
	if err != nil {
		return nil, err
	}
	if exists != nil {
		return nil, core.Fail(409, "该分组下已有同名文档")
	}
	old := row["parent_path"].(string)
	if old == parent {
		return row, nil
	}
	if old != "" {
		if _, err = tx.Exec(ctx, "INSERT INTO document_groups(library_id,path,created_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", library, old, core.Now()); err != nil {
			return nil, err
		}
	}
	if _, err = tx.Exec(ctx, "UPDATE documents SET parent_path=$1 WHERE id=$2", parent, id); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, "DELETE FROM directory_order WHERE library_id=$1 AND node_id=$2", library, "d:"+id); err != nil {
		return nil, err
	}
	row["parent_path"] = parent
	return row, nil
}
func (s *Service) updateGroup(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Path, Name string
		Parent     string `json:"parent_path"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	old, err := parentPath(body.Path)
	if err != nil {
		return nil, err
	}
	parent, err := parentPath(body.Parent)
	if err != nil {
		return nil, err
	}
	var target string
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		var err error
		target, err = relocateGroup(r, tx, old, strings.TrimSpace(body.Name), parent)
		if err != nil {
			return err
		}
		_, err = tx.Exec(r.Context(), "UPDATE libraries SET updated_at=$1 WHERE id=$2", core.Now(), r.PathValue("library_id"))
		return err
	})
	return core.Row{"path": target}, err
}
func (s *Service) moveDocument(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Parent string `json:"parent_path"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	parent, err := parentPath(body.Parent)
	if err != nil {
		return nil, err
	}
	var result core.Row
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		row, err := relocateDocument(r, tx, r.PathValue("document_id"), parent)
		if err != nil {
			return err
		}
		result = Data(row)
		_, err = tx.Exec(r.Context(), "UPDATE libraries SET updated_at=$1 WHERE id=$2", core.Now(), r.PathValue("library_id"))
		return err
	})
	return result, err
}
func (s *Service) moveNode(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Node   string   `json:"node_id"`
		Parent string   `json:"parent_path"`
		Order  []string `json:"ordered_ids"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	parent, err := parentPath(body.Parent)
	if err != nil {
		return nil, err
	}
	kind, identifier, ok := strings.Cut(body.Node, ":")
	if !ok || len(body.Order) == 0 || len(body.Order) > 10000 {
		return nil, core.Fail(400, "无效的目录节点")
	}
	ctx := r.Context()
	library := r.PathValue("library_id")
	moved := body.Node
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		switch kind {
		case "g":
			old, err := parentPath(identifier)
			if err != nil {
				return err
			}
			target, err := relocateGroup(r, tx, old, path.Base(old), parent)
			if err != nil {
				return err
			}
			moved = "g:" + target
		case "d":
			if _, err := relocateDocument(r, tx, identifier, parent); err != nil {
				return err
			}
		default:
			return core.Fail(400, "无效的目录节点")
		}
		parents, err := core.Rows(ctx, tx, "SELECT path FROM document_groups WHERE library_id=$1 UNION SELECT parent_path AS path FROM documents WHERE library_id=$1 AND parent_path<>''", library)
		if err != nil {
			return err
		}
		siblings := map[string]bool{}
		for _, row := range parents {
			parts := strings.Split(row["path"].(string), "/")
			for i := 1; i <= len(parts); i++ {
				p := strings.Join(parts[:i], "/")
				if parentOf(p) == parent {
					siblings["g:"+p] = true
				}
			}
		}
		docs, err := core.Rows(ctx, tx, "SELECT id FROM documents WHERE library_id=$1 AND parent_path=$2", library, parent)
		if err != nil {
			return err
		}
		for _, doc := range docs {
			siblings["d:"+doc["id"].(string)] = true
		}
		if !siblings[moved] || len(siblings) != len(body.Order) {
			return core.Fail(409, "目录已更新，请刷新后重试")
		}
		for i, node := range body.Order {
			if !siblings[node] {
				return core.Fail(409, "目录已更新，请刷新后重试")
			}
			delete(siblings, node)
			if _, err = tx.Exec(ctx, "INSERT INTO directory_order(library_id,node_id,position) VALUES($1,$2,$3) ON CONFLICT(library_id,node_id) DO UPDATE SET position=EXCLUDED.position", library, node, i); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", core.Now(), library)
		return err
	})
	return core.Row{"node_id": moved}, err
}
