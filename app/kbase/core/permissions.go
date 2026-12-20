package core

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
)

type User struct {
	ID       string `json:"id"`
	Account  string `json:"account"`
	Nickname string `json:"nickname"`
}

func (u User) Profile() Row {
	return Row{"id": u.ID, "account": u.Account, "nickname": u.Nickname, "avatar": nil}
}
func Token(r *Request) string {
	value := strings.TrimSpace(r.Header.Get("Authorization"))
	if strings.HasPrefix(strings.ToLower(value), "bearer ") {
		return strings.TrimSpace(value[7:])
	}
	return value
}
func CurrentUser(r *Request) (User, error) {
	token := Token(r)
	if token == "" {
		return User{}, Fail(401, "请先登录")
	}
	var u User
	err := r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		row, err := One(r.Context(), tx, `SELECT u.id,u.account,u.nickname FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2`, Hash(token), Now())
		if err != nil {
			return err
		}
		if row == nil {
			return Fail(401, "登录已过期，请重新登录")
		}
		u = User{row["id"].(string), row["account"].(string), row["nickname"].(string)}
		return nil
	})
	return u, err
}
func Admin(role string) bool  { return role == "owner" || role == "admin" }
func Editor(role string) bool { return Admin(role) || role == "normal" }
func allowed(role string, roles []string) bool {
	if len(roles) == 0 {
		return role != ""
	}
	for _, value := range roles {
		if role == value {
			return true
		}
	}
	return false
}
func RequireTeam(ctx context.Context, tx pgx.Tx, user, team string, roles ...string) (Row, error) {
	row, err := One(ctx, tx, `SELECT t.*,m.role FROM teams t JOIN members m ON m.team_id=t.id WHERE t.id=$1 AND m.user_id=$2`, team, user)
	if err != nil {
		return nil, err
	}
	if row == nil || !allowed(row["role"].(string), roles) {
		return nil, Fail(403, "没有访问该团队或执行此操作的权限")
	}
	return row, nil
}
func RequireTeamAccess(ctx context.Context, tx pgx.Tx, user, team string) (Row, error) {
	row, err := One(ctx, tx, `SELECT t.* FROM teams t WHERE t.id=$1 AND (EXISTS(SELECT 1 FROM members m WHERE m.team_id=t.id AND m.user_id=$2) OR EXISTS(SELECT 1 FROM library_members lm JOIN libraries l ON l.id=lm.library_id WHERE l.team_id=t.id AND lm.user_id=$2))`, team, user)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, Fail(403, "没有访问该团队的权限")
	}
	return row, nil
}
func RequireLibrary(ctx context.Context, tx pgx.Tx, user, team, library string, roles ...string) (Row, error) {
	row, err := One(ctx, tx, `SELECT l.*,CASE WHEN m.role IN ('owner','admin') THEN m.role ELSE COALESCE(lm.role,m.role) END AS role FROM libraries l LEFT JOIN members m ON m.team_id=l.team_id AND m.user_id=$1 LEFT JOIN library_members lm ON lm.library_id=l.id AND lm.user_id=$1 WHERE l.id=$2`, user, library)
	if err != nil {
		return nil, err
	}
	if row == nil || row["role"] == nil || (team != "" && row["team_id"] != team) || !allowed(row["role"].(string), roles) {
		return nil, Fail(403, "没有访问该知识库或执行此操作的权限")
	}
	return row, nil
}
func RequireLibraryToken(ctx context.Context, tx pgx.Tx, hash, team, library string) (Row, error) {
	row, err := One(ctx, tx, `SELECT lt.id AS token_id,l.id,l.name,l.team_id FROM library_tokens lt JOIN libraries l ON l.id=lt.library_id WHERE lt.token_hash=$1 AND lt.revoked_at IS NULL AND (lt.expires_at IS NULL OR lt.expires_at>$2)`, hash, Now())
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, Fail(401, "知识库 API Token 无效、已过期或已撤销")
	}
	if (team != "" && row["team_id"] != team) || (library != "" && row["id"] != library) {
		return nil, Fail(403, "该 Token 无权访问所选知识库")
	}
	return row, nil
}
func LibraryTokenHash(r *Request) (string, error) {
	raw := strings.TrimSpace(r.Header.Get("Authorization"))
	token := Token(r)
	if !strings.HasPrefix(strings.ToLower(raw), "bearer ") || !strings.HasPrefix(token, "kb_") || len(token) != 46 {
		return "", Fail(401, "请提供知识库 API Token")
	}
	return Hash(token), nil
}
