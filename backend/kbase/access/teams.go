package access

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/core"
)

const prefix = "/api/v1/knowledge-workspace"
const teamPath = prefix + "/teams/{team_id}"
const libraryPath = teamPath + "/libraries/{library_id}"

type resourceName struct{ Name, Description string }

func (b *resourceName) validate() error {
	b.Name = strings.TrimSpace(b.Name)
	b.Description = strings.TrimSpace(b.Description)
	if b.Name == "" || utf8.RuneCountInString(b.Name) > 128 || utf8.RuneCountInString(b.Description) > 2000 {
		return core.Fail(422, "名称或描述长度无效")
	}
	return nil
}
func RegisterTeams(app *core.App, mux *http.ServeMux) {
	app.Handle(mux, "GET "+prefix+"/teams", listTeams)
	app.Handle(mux, "POST "+prefix+"/teams", createTeam)
	app.Handle(mux, "GET "+teamPath+"/members", listMembers)
	app.Handle(mux, "POST "+teamPath+"/members", addMember)
	app.Handle(mux, "PATCH "+teamPath+"/members/{member_id}", changeMember)
	app.Handle(mux, "GET "+teamPath+"/libraries", listLibraries)
	app.Handle(mux, "POST "+teamPath+"/libraries", createLibrary)
	app.Handle(mux, "GET "+libraryPath+"/members", listLibraryMembers)
	app.Handle(mux, "POST "+libraryPath+"/members", addLibraryMember)
	app.Handle(mux, "PATCH "+libraryPath+"/members/{member_id}", changeLibraryMember)
}
func listTeams(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var rows []core.Row
	err = r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		var err error
		rows, err = core.Rows(r.Context(), tx, `SELECT t.id,t.name,t.description,COALESCE(m.role,'reader') AS role,m.user_id IS NOT NULL AS is_member,(SELECT COUNT(*) FROM members WHERE team_id=t.id) AS member_count FROM teams t LEFT JOIN members m ON t.id=m.team_id AND m.user_id=$1 WHERE m.user_id IS NOT NULL OR EXISTS(SELECT 1 FROM library_members lm JOIN libraries l ON l.id=lm.library_id WHERE l.team_id=t.id AND lm.user_id=$1) ORDER BY t.created_at,t.id`, u.ID)
		return err
	})
	return rows, err
}
func createTeam(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body resourceName
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if err = body.validate(); err != nil {
		return nil, err
	}
	id := core.ID()
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(), "INSERT INTO teams(id,name,description,owner_id,created_at) VALUES($1,$2,$3,$4,$5)", id, body.Name, body.Description, u.ID, core.Now()); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), "INSERT INTO members(team_id,user_id,role) VALUES($1,$2,'owner')", id, u.ID)
		return err
	})
	return core.Row{"id": id, "name": body.Name, "description": body.Description, "role": "owner", "member_count": 1, "is_member": true}, err
}
func listMembers(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	var rows []core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team); err != nil {
			return err
		}
		var err error
		rows, err = core.Rows(ctx, tx, `SELECT u.id,u.nickname AS name,u.account,m.role FROM members m JOIN users u ON m.user_id=u.id WHERE m.team_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,u.nickname,u.id`, team)
		return err
	})
	return rows, err
}
func addMember(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body MemberInput
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin"); err != nil {
			return err
		}
		member, err := resolveMember(ctx, tx, body)
		if err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT role FROM members WHERE team_id=$1 AND user_id=$2", team, member["id"])
		if err != nil {
			return err
		}
		if row != nil {
			return core.Fail(409, "该用户已经是团队成员")
		}
		_, err = tx.Exec(ctx, "INSERT INTO members(team_id,user_id,role) VALUES($1,$2,$3)", team, member["id"], body.Role)
		member["role"] = body.Role
		result = member
		return err
	})
	return result, err
}
func changeMember(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct{ Role string }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if !validRole(body.Role) {
		return nil, core.Fail(422, "角色无效")
	}
	ctx := r.Context()
	team, memberID := r.PathValue("team_id"), r.PathValue("member_id")
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin"); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT u.id,u.nickname AS name,u.account,m.role FROM members m JOIN users u ON m.user_id=u.id WHERE m.team_id=$1 AND m.user_id=$2", team, memberID)
		if err != nil {
			return err
		}
		if row == nil {
			return core.Fail(404, "团队成员不存在")
		}
		if row["role"] == "owner" {
			return core.Fail(403, "团队所有者角色不可修改")
		}
		_, err = tx.Exec(ctx, "UPDATE members SET role=$1 WHERE team_id=$2 AND user_id=$3", body.Role, team, memberID)
		row["role"] = body.Role
		result = row
		return err
	})
	return result, err
}
func listLibraries(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team := r.PathValue("team_id")
	var rows []core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireTeamAccess(ctx, tx, u.ID, team); err != nil {
			return err
		}
		var err error
		rows, err = core.Rows(ctx, tx, `SELECT l.id,l.team_id,l.name,l.description,l.updated_at,CASE WHEN m.role IN ('owner','admin') THEN m.role ELSE COALESCE(lm.role,m.role) END AS role,COUNT(d.id) AS document_count,COALESCE(SUM(d.image_count),0) AS image_count,COALESCE(SUM(CASE WHEN d.image_count>0 THEN 1 ELSE 0 END),0) AS image_document_count FROM libraries l LEFT JOIN documents d ON d.library_id=l.id LEFT JOIN members m ON m.team_id=l.team_id AND m.user_id=$1 LEFT JOIN library_members lm ON lm.library_id=l.id AND lm.user_id=$1 WHERE l.team_id=$2 AND (m.user_id IS NOT NULL OR lm.user_id IS NOT NULL) GROUP BY l.id,m.role,lm.role ORDER BY l.updated_at DESC,l.id`, u.ID, team)
		return err
	})
	return rows, err
}
func createLibrary(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body resourceName
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if err = body.validate(); err != nil {
		return nil, err
	}
	ctx := r.Context()
	id, team, timestamp := core.ID(), r.PathValue("team_id"), core.Now()
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		m, err := core.RequireTeam(ctx, tx, u.ID, team, "owner", "admin", "normal")
		if err != nil {
			return err
		}
		exists, err := core.One(ctx, tx, "SELECT 1 FROM libraries WHERE team_id=$1 AND name=$2", team, body.Name)
		if err != nil {
			return err
		}
		if exists != nil {
			return core.Fail(409, "该团队下已存在同名文档库")
		}
		_, err = tx.Exec(ctx, "INSERT INTO libraries(id,team_id,name,description,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$5)", id, team, body.Name, body.Description, timestamp)
		result = core.Row{"id": id, "team_id": team, "name": body.Name, "description": body.Description, "role": m["role"], "updated_at": timestamp, "document_count": 0, "image_count": 0, "image_document_count": 0}
		return err
	})
	return result, err
}
func listLibraryMembers(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	var rows []core.Row
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin"); err != nil {
			return err
		}
		var err error
		rows, err = core.Rows(ctx, tx, `SELECT u.id,u.nickname AS name,u.account,m.role AS team_role,lm.role AS library_role,CASE WHEN m.role IN ('owner','admin') THEN m.role ELSE COALESCE(lm.role,m.role) END AS role FROM users u LEFT JOIN members m ON m.user_id=u.id AND m.team_id=$1 LEFT JOIN library_members lm ON lm.user_id=u.id AND lm.library_id=$2 WHERE m.user_id IS NOT NULL OR lm.user_id IS NOT NULL ORDER BY CASE WHEN m.role='owner' THEN 0 WHEN m.role='admin' OR lm.role='admin' THEN 1 WHEN COALESCE(lm.role,m.role)='normal' THEN 2 ELSE 3 END,u.nickname,u.id`, team, library)
		return err
	})
	return rows, err
}
func addLibraryMember(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	var body MemberInput
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin"); err != nil {
			return err
		}
		member, err := resolveMember(ctx, tx, body)
		if err != nil {
			return err
		}
		role, err := core.One(ctx, tx, "SELECT role FROM members WHERE team_id=$1 AND user_id=$2", team, member["id"])
		if err != nil {
			return err
		}
		if role != nil && core.Admin(role["role"].(string)) {
			return core.Fail(403, "团队管理员的知识库权限由团队角色决定")
		}
		previous, err := core.One(ctx, tx, "SELECT role FROM library_members WHERE library_id=$1 AND user_id=$2", library, member["id"])
		if err != nil {
			return err
		}
		if previous != nil {
			return core.Fail(409, "该成员已有知识库角色，请在列表调整")
		}
		_, err = tx.Exec(ctx, "INSERT INTO library_members(library_id,user_id,role) VALUES($1,$2,$3)", library, member["id"], body.Role)
		member["role"] = body.Role
		result = member
		return err
	})
	return result, err
}
func changeLibraryMember(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library, member := r.PathValue("team_id"), r.PathValue("library_id"), r.PathValue("member_id")
	var body struct{ Role *string }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Role != nil && !validRole(*body.Role) {
		return nil, core.Fail(422, "角色无效")
	}
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin"); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT role FROM members WHERE team_id=$1 AND user_id=$2", team, member)
		if err != nil {
			return err
		}
		if row != nil && core.Admin(row["role"].(string)) {
			return core.Fail(403, "团队管理员的知识库权限由团队角色决定")
		}
		exists, err := core.One(ctx, tx, "SELECT id FROM users WHERE id=$1 AND (EXISTS(SELECT 1 FROM members WHERE team_id=$2 AND user_id=$1) OR EXISTS(SELECT 1 FROM library_members WHERE library_id=$3 AND user_id=$1))", member, team, library)
		if err != nil {
			return err
		}
		if exists == nil {
			return core.Fail(404, "成员不存在")
		}
		if body.Role == nil {
			_, err = tx.Exec(ctx, "DELETE FROM library_members WHERE library_id=$1 AND user_id=$2", library, member)
		} else {
			_, err = tx.Exec(ctx, "INSERT INTO library_members(library_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT(library_id,user_id) DO UPDATE SET role=EXCLUDED.role", library, member, *body.Role)
		}
		return err
	})
	return core.Row{"id": member, "role": body.Role}, err
}
