package access

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/pbkdf2"
	"ragflow/backend/kbase/core"
)

const passwordIterations = 480000

var dummyHash = passwordHash("workspace-password-verification")

func passwordHash(password string) string {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	digest := pbkdf2.Key([]byte(password), salt, passwordIterations, 32, sha256.New)
	return fmt.Sprintf("pbkdf2_sha256$%d$%s$%s", passwordIterations, hex.EncodeToString(salt), hex.EncodeToString(digest))
}
func verifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2_sha256" {
		return false
	}
	iter, err := strconv.Atoi(parts[1])
	if err != nil || iter <= 0 || iter > 2000000 {
		return false
	}
	salt, err := hex.DecodeString(parts[2])
	if err != nil {
		return false
	}
	expected, err := hex.DecodeString(parts[3])
	if err != nil || len(expected) != 32 {
		return false
	}
	actual := pbkdf2.Key([]byte(password), salt, iter, len(expected), sha256.New)
	return subtle.ConstantTimeCompare(actual, expected) == 1
}

func RegisterAccounts(app *core.App, mux *http.ServeMux) {
	app.Handle(mux, "POST /api/v1/auth/login", login)
	app.Handle(mux, "POST /api/v1/auth/logout", logout)
	app.Handle(mux, "GET /api/v1/users/me", me)
	app.Handle(mux, "PATCH /api/v1/users/me", updateMe)
}
func login(r *core.Request) (any, error) {
	var body struct{ Account, Email, Password string }
	if err := core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Account == "" {
		body.Account = body.Email
	}
	account := strings.ToLower(strings.TrimSpace(body.Account))
	if account == "" || utf8.RuneCountInString(account) > 254 || body.Password == "" || utf8.RuneCountInString(body.Password) > 256 {
		return nil, core.Fail(422, "请求参数格式不正确，请检查输入。")
	}
	var row core.Row
	err := r.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		var err error
		row, err = core.One(r.Context(), tx, "SELECT id,account,nickname,password_hash FROM users WHERE account=$1", account)
		return err
	})
	if err != nil {
		return nil, err
	}
	encoded := dummyHash
	if row != nil {
		encoded = row["password_hash"].(string)
	}
	if !verifyPassword(body.Password, encoded) || row == nil {
		return nil, core.Fail(400, "账号或密码不正确")
	}
	u := core.User{ID: row["id"].(string), Account: row["account"].(string), Nickname: row["nickname"].(string)}
	token := core.RandomToken()
	err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := tx.Exec(r.Context(), "DELETE FROM sessions WHERE expires_at<=$1", core.Now()); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)", core.Hash(token), u.ID, core.TimeText(time.Now().Add(7*24*time.Hour)))
		return err
	})
	if err != nil {
		return nil, err
	}
	r.Writer.Header().Set("Authorization", "Bearer "+token)
	result := u.Profile()
	result["access_token"] = token
	return result, nil
}
func logout(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	return nil, r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		_, err := tx.Exec(r.Context(), "DELETE FROM sessions WHERE token_hash=$1 AND user_id=$2", core.Hash(core.Token(r)), u.ID)
		return err
	})
}
func me(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	return u.Profile(), nil
}
func updateMe(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	var body struct{ Nickname *string }
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Nickname != nil {
		name := strings.TrimSpace(*body.Nickname)
		if name == "" || utf8.RuneCountInString(name) > 100 {
			return nil, core.Fail(400, "名称不能为空且长度不能超过100")
		}
		if err = r.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
			_, err := tx.Exec(r.Context(), "UPDATE users SET nickname=$1 WHERE id=$2", name, u.ID)
			return err
		}); err != nil {
			return nil, err
		}
		u.Nickname = name
	}
	return u.Profile(), nil
}

type MemberInput struct {
	Account  string
	Role     string
	Nickname *string
	Password *string
}

func validRole(role string) bool { return role == "admin" || role == "normal" || role == "reader" }
func resolveMember(ctx context.Context, tx pgx.Tx, body MemberInput) (core.Row, error) {
	account := strings.ToLower(strings.TrimSpace(body.Account))
	if account == "" || utf8.RuneCountInString(account) > 254 || !validRole(body.Role) {
		return nil, core.Fail(422, "成员账号或角色无效")
	}
	member, err := core.One(ctx, tx, "SELECT id,nickname AS name,account FROM users WHERE account=$1", account)
	if err != nil {
		return nil, err
	}
	if body.Nickname != nil || body.Password != nil {
		if body.Nickname == nil || body.Password == nil {
			return nil, core.Fail(400, "创建成员账号需要填写姓名和初始密码")
		}
		if member != nil {
			return nil, core.Fail(409, "该账号已存在，请选择添加已有账号")
		}
		name := strings.TrimSpace(*body.Nickname)
		if name == "" || utf8.RuneCountInString(name) > 100 || utf8.RuneCountInString(*body.Password) < 8 || utf8.RuneCountInString(*body.Password) > 256 {
			return nil, core.Fail(422, "姓名或初始密码格式不正确")
		}
		id := core.ID()
		_, err = tx.Exec(ctx, "INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES($1,$2,$3,$4,$5)", id, account, name, passwordHash(*body.Password), core.Now())
		if err != nil {
			return nil, err
		}
		return core.Row{"id": id, "name": name, "account": account}, nil
	}
	if member == nil {
		return nil, core.Fail(404, "该账号不存在，请选择新建成员账号")
	}
	return member, nil
}

// InitializeAdmin provisions the first admin in an empty workspace.
func InitializeAdmin(ctx context.Context, app *core.App, account, nickname, password string) error {
	account = strings.ToLower(strings.TrimSpace(account))
	nickname = strings.TrimSpace(nickname)
	if account == "" || nickname == "" || utf8.RuneCountInString(password) < 8 || utf8.RuneCountInString(password) > 256 {
		return core.Fail(422, "请提供账号、姓名和至少8位密码")
	}
	return app.Tx(ctx, true, func(tx pgx.Tx) error {
		row, err := core.One(ctx, tx, "SELECT 1 FROM users LIMIT 1")
		if err != nil {
			return err
		}
		if row != nil {
			return core.Fail(409, "系统已有账号")
		}
		_, err = tx.Exec(ctx, "INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES($1,$2,$3,$4,$5)", core.ID(), account, nickname, passwordHash(password), core.Now())
		return err
	})
}
