package access

import (
	"encoding/json"
	"github.com/jackc/pgx/v5"
	"net/http"
	"ragflow/backend/kbase/core"
	"strings"
	"time"
	"unicode/utf8"
)

const tokenFields = "id,name,token_hint,created_at,expires_at,revoked_at"

func RegisterTokens(app *core.App, mux *http.ServeMux) {
	app.Handle(mux, "GET "+libraryPath+"/tokens", listTokens)
	app.Handle(mux, "POST "+libraryPath+"/tokens", createToken)
	app.Handle(mux, "DELETE "+libraryPath+"/tokens/{token_id}", removeToken)
}
func listTokens(r *core.Request) (any, error) {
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
		rows, err = core.Rows(ctx, tx, "SELECT "+tokenFields+" FROM library_tokens WHERE library_id=$1 ORDER BY created_at DESC,id DESC", library)
		return err
	})
	return rows, err
}
func createToken(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct {
		Name    string
		Expires json.RawMessage `json:"expires_in_days"`
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return nil, core.Fail(400, "Token 名称无效")
	}
	days := 90
	var expiry any
	if len(body.Expires) == 0 || string(body.Expires) != "null" {
		if len(body.Expires) > 0 && json.Unmarshal(body.Expires, &days) != nil {
			return nil, core.Fail(422, "有效期无效")
		}
		if days != 30 && days != 90 && days != 365 {
			return nil, core.Fail(422, "有效期无效")
		}
		expiry = core.TimeText(time.Now().Add(time.Duration(days) * 24 * time.Hour))
	}
	ctx := r.Context()
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	token, id := "kb_"+core.RandomToken(), core.ID()
	var result core.Row
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin"); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "INSERT INTO library_tokens(id,library_id,name,token_hash,token_hint,created_by,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", id, library, name, core.Hash(token), token[:10]+"…"+token[len(token)-4:], u.ID, core.Now(), expiry)
		if err != nil {
			return err
		}
		result, err = core.One(ctx, tx, "SELECT "+tokenFields+" FROM library_tokens WHERE id=$1", id)
		if err == nil {
			result["token"] = token
		}
		return err
	})
	r.Writer.Header().Set("Cache-Control", "no-store")
	return result, err
}
func removeToken(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library, id := r.PathValue("team_id"), r.PathValue("library_id"), r.PathValue("token_id")
	return nil, r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin"); err != nil {
			return err
		}
		result, err := tx.Exec(ctx, "UPDATE library_tokens SET revoked_at=COALESCE(revoked_at,$1) WHERE id=$2 AND library_id=$3", core.Now(), id, library)
		if err != nil {
			return err
		}
		if result.RowsAffected() != 1 {
			return core.Fail(404, "Token 不存在")
		}
		return nil
	})
}
