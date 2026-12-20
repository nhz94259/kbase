package documents

import (
	"github.com/jackc/pgx/v5"
	"net/http"
	"ragflow/backend/kbase/core"
	"strings"
	"unicode/utf8"
)

func (s *Service) registerDiscussion(mux *http.ServeMux) {
	s.App.Handle(mux, "GET "+documentRoute+"/discussion", s.discussion)
	s.App.Handle(mux, "POST "+documentRoute+"/comments", s.comment)
	s.App.Handle(mux, "DELETE "+documentRoute+"/comments/{comment_id}", s.removeComment)
	s.App.Handle(mux, "PUT "+documentRoute+"/like", s.like)
}
func (s *Service) discussion(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	page, _, err := pagination(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	doc := r.PathValue("document_id")
	var result core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		library, err := access(r, tx, u, false)
		if err != nil {
			return err
		}
		if _, err = document(r, tx); err != nil {
			return err
		}
		comments, err := core.Rows(ctx, tx, "SELECT c.id,c.user_id,u.nickname AS author,c.content,c.created_at FROM document_comments c JOIN users u ON u.id=c.user_id WHERE c.document_id=$1 ORDER BY c.created_at DESC,c.id DESC LIMIT 50 OFFSET $2", doc, (page-1)*50)
		if err != nil {
			return err
		}
		role := library["role"].(string)
		for _, comment := range comments {
			comment["can_delete"] = core.Admin(role) || (core.Editor(role) && comment["user_id"] == u.ID)
		}
		var count, likes int64
		var liked bool
		if err = tx.QueryRow(ctx, "SELECT (SELECT COUNT(*) FROM document_comments WHERE document_id=$1),(SELECT COUNT(*) FROM document_likes WHERE document_id=$1),EXISTS(SELECT 1 FROM document_likes WHERE document_id=$1 AND user_id=$2)", doc, u.ID).Scan(&count, &likes, &liked); err != nil {
			return err
		}
		result = core.Row{"comments": comments, "comment_count": count, "like_count": likes, "liked": liked}
		return nil
	})
	return result, err
}
func (s *Service) comment(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct{ Content string }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	content := strings.TrimSpace(body.Content)
	if content == "" || utf8.RuneCountInString(content) > 2000 {
		return nil, core.Fail(400, "评论内容无效")
	}
	id := core.ID()
	ctx := r.Context()
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "INSERT INTO document_comments(id,document_id,user_id,content,created_at) VALUES($1,$2,$3,$4,$5)", id, r.PathValue("document_id"), u.ID, content, core.Now())
		return err
	})
	return core.Row{"id": id}, err
}
func (s *Service) removeComment(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		lib, err := access(r, tx, u, true)
		if err != nil {
			return err
		}
		if _, err = document(r, tx); err != nil {
			return err
		}
		id, doc := r.PathValue("comment_id"), r.PathValue("document_id")
		comment, err := core.One(ctx, tx, "SELECT user_id FROM document_comments WHERE id=$1 AND document_id=$2", id, doc)
		if err != nil {
			return err
		}
		if comment == nil {
			return core.Fail(404, "评论不存在")
		}
		if !core.Admin(lib["role"].(string)) && comment["user_id"] != u.ID {
			return core.Fail(403, "仅可删除自己的评论")
		}
		_, err = tx.Exec(ctx, "DELETE FROM document_comments WHERE id=$1 AND document_id=$2", id, doc)
		return err
	})
	return core.Row{"deleted": true}, err
}
func (s *Service) like(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	var body struct{ Liked *bool }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Liked == nil {
		return nil, core.Fail(422, "点赞状态无效")
	}
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := access(r, tx, u, true); err != nil {
			return err
		}
		if _, err := document(r, tx); err != nil {
			return err
		}
		doc := r.PathValue("document_id")
		var err error
		if *body.Liked {
			_, err = tx.Exec(ctx, "INSERT INTO document_likes(document_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING", doc, u.ID)
		} else {
			_, err = tx.Exec(ctx, "DELETE FROM document_likes WHERE document_id=$1 AND user_id=$2", doc, u.ID)
		}
		return err
	})
	return core.Row{"liked": *body.Liked}, err
}
