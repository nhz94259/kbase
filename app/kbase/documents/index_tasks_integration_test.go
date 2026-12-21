//go:build integration

package documents

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/core"
)

func indexTaskDatabase(t *testing.T) *core.App {
	t.Helper()
	dsn := os.Getenv("WORKSPACE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated PostgreSQL test database required")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	name := "kbase_index_tasks_" + core.ID()
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); err != nil {
		admin.Close(ctx)
		t.Fatal(err)
	}
	parsed, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	parsed.Path = "/" + name
	t.Cleanup(func() {
		_, err := admin.Exec(ctx, "DROP DATABASE "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)")
		if err != nil {
			t.Error(err)
		}
		admin.Close(ctx)
	})
	dir := t.TempDir()
	app, err := core.Open(ctx, parsed.String(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.Pool.Close() })
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := app.Pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	for _, user := range []string{"owner", "editor", "viewer", "outsider"} {
		exec("INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES($1,$1,$1,'unused',$2)", user, core.Now())
		exec("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)", core.Hash(user+"-token"), user, core.TimeText(time.Now().Add(time.Hour)))
	}
	exec("INSERT INTO teams(id,name,owner_id,created_at) VALUES('team','Team','owner',$1),('foreign','Foreign','outsider',$1)", core.Now())
	exec("INSERT INTO members(team_id,user_id,role) VALUES('team','owner','owner'),('team','editor','normal'),('foreign','outsider','owner')")
	exec("INSERT INTO libraries(id,team_id,name,created_at,updated_at) VALUES('a','team','A',$1,$1),('b','team','B',$1,$1),('c','foreign','C',$1,$1)", core.Now())
	exec("INSERT INTO library_members(library_id,user_id,role) VALUES('a','viewer','reader')")
	exec("INSERT INTO documents(id,library_id,name,size,source_path,sha256,created_at,updated_at) VALUES('old','a','Legacy.md',1,'old','old',$1,$1)", core.Now())
	// Recreate the precise v12 layout in this disposable database and verify upgrade preserves the preexisting row.
	exec("ALTER TABLE chunks DROP CONSTRAINT chunks_embedding_dimension_check")
	exec("ALTER TABLE chunks ALTER COLUMN embedding TYPE BYTEA USING NULL::bytea")
	exec("DROP FUNCTION kbase_vector_from_bytes(bytea, integer)")
	exec("DROP TRIGGER document_revision_snapshot ON documents")
	exec("DROP FUNCTION capture_document_revision()")
	exec("DROP TABLE document_revisions")
	exec("ALTER TABLE documents DROP COLUMN content_updated_by, DROP COLUMN content_updated_at, DROP COLUMN content_update_source")
	exec("UPDATE workspace_schema_version SET version=12")
	app.Pool.Close()
	app, err = core.Open(ctx, parsed.String(), dir)
	if err != nil {
		t.Fatal(err)
	}
	var version int
	if err = app.Pool.QueryRow(ctx, "SELECT version FROM workspace_schema_version").Scan(&version); err != nil || version != 15 {
		t.Fatalf("migration version=%d err=%v", version, err)
	}
	var actor *string
	if err = app.Pool.QueryRow(ctx, "SELECT content_updated_by FROM documents WHERE id='old'").Scan(&actor); err != nil || actor != nil {
		t.Fatalf("legacy actor must remain unknown: %v %v", actor, err)
	}
	return app
}

func TestIndexTasksScopeAndActor(t *testing.T) {
	app := indexTaskDatabase(t)
	ctx := context.Background()
	service := &Service{App: app, EmbeddingModel: "test-model"}
	mux := http.NewServeMux()
	service.Register(mux)
	call := func(user, method, path string, body []byte, contentType, team string, expected int) any {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		if user != "" {
			req.Header.Set("Authorization", "Bearer "+user+"-token")
		}
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("X-Knowledge-Workspace-Team", team)
		recorder := httptest.NewRecorder()
		mux.ServeHTTP(recorder, req)
		if recorder.Code != expected {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, recorder.Code, expected, recorder.Body.String())
		}
		var envelope struct {
			Data any `json:"data"`
		}
		if err := json.Unmarshal(recorder.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		return envelope.Data
	}
	request := func(user, method, path string, body any, team string, expected int) any {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return call(user, method, path, raw, "application/json", team, expected)
	}
	prefix := "/api/v1/knowledge-workspace/teams/"
	list := func(user, path string) map[string]any {
		return request(user, "GET", prefix+path, nil, "", 200).(map[string]any)
	}
	// Include every durable queue state, plus one other library and one other team.
	states := []struct {
		id, status, stage string
		retry             float64
		published         *int
	}{
		{"queued", "SCHEDULED", "parse", 0, nil},
		{"retrying", "SCHEDULED", "embed", float64(time.Now().Add(time.Hour).Unix()), nil},
		{"parsing", "RUNNING", "parse", 0, nil},
		{"embedding", "RUNNING", "embed", 0, nil},
		{"failed", "FAILED", "embed", 0, nil},
		{"published", "COMPLETED", "parse", 0, new(int)},
		{"stopped", "STOPPED", "parse", 0, nil},
		{"stopping", "STOPPING", "parse", 0, nil},
	}
	for _, s := range states {
		_, err := app.Pool.Exec(ctx, `INSERT INTO documents(id,library_id,name,size,source_path,sha256,ingestion_status,ingestion_stage,retry_at,published_revision,created_at,updated_at) VALUES($1,'a',$1,1,$1,$1,$2,$3,$4,$5,$6,$6)`, s.id, s.status, s.stage, s.retry, s.published, core.Now())
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, library := range []string{"b", "c"} {
		if _, err := app.Pool.Exec(ctx, `INSERT INTO documents(id,library_id,name,size,source_path,sha256,ingestion_status,created_at,updated_at) VALUES($1,$1,$1,1,$1,$1,'SCHEDULED',$2,$2)`, library, core.Now()); err != nil {
			t.Fatal(err)
		}
	}
	all := list("owner", "team/indexing")
	if all["total"] != float64(10) {
		t.Fatalf("total %v", all)
	}
	counts := all["summary"].(map[string]any)["counts"].(map[string]any)
	for _, state := range indexTaskStates {
		want := float64(1)
		if state == "queued" {
			want = 2
		}
		if counts[state] != want {
			t.Errorf("state %s=%v, want %v", state, counts[state], want)
		}
	}
	filtered := list("owner", "team/indexing?library_id=a&state=embedding&page_size=1")
	if filtered["total"] != float64(1) || filtered["tasks"].([]any)[0].(map[string]any)["id"] != "embedding" {
		t.Fatalf("filtered=%v", filtered)
	}
	if got := list("owner", "team/indexing?library_id=a&page=2&page_size=3"); got["total"] != float64(9) || len(got["tasks"].([]any)) != 3 {
		t.Fatalf("pagination %v", got)
	}
	if got := list("viewer", "team/indexing"); got["total"] != float64(9) {
		t.Fatalf("library-only scope %v", got)
	}
	request("viewer", "GET", prefix+"team/indexing?library_id=b", nil, "", 403)
	request("viewer", "GET", prefix+"foreign/indexing", nil, "", 403)
	request("owner", "GET", prefix+"team/indexing?library_id=c", nil, "", 403)
	request("", "GET", prefix+"team/indexing", nil, "", 401)
	request("owner", "GET", prefix+"team/indexing?state=invalid", nil, "", 422)

	// Actual document update and retry through the supported APIs: retry operator is not the content updater.
	doc := request("owner", "POST", "/api/v1/datasets/a/documents/markdown", map[string]string{"title": "actor-fixture"}, "team", 200).(map[string]any)
	id := doc["id"].(string)
	pathname := fmt.Sprintf("/api/v1/datasets/a/documents/%s/markdown", id)
	body := map[string]any{"title": "actor-fixture", "content": "new policy", "revision": doc["revision"]}
	published := request("editor", "PUT", pathname, body, "team", 200).(map[string]any)
	checkActor := func(want string) {
		t.Helper()
		found := list("owner", "team/indexing?keywords=actor-fixture")["tasks"].([]any)
		if len(found) != 1 || found[0].(map[string]any)["operator_name"] != want {
			t.Fatalf("actor: %v", found)
		}
	}
	checkActor("editor")
	body["revision"] = published["revision"]
	request("owner", "PUT", pathname, body, "team", 200)
	checkActor("editor")
	if _, err := app.Pool.Exec(ctx, "UPDATE documents SET ingestion_status='FAILED' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	request("viewer", "POST", "/api/v1/datasets/a/documents/parse", map[string]any{"document_ids": []string{id}}, "team", 403)
	request("owner", "POST", "/api/v1/datasets/a/documents/parse", map[string]any{"document_ids": []string{id}}, "team", 200)
	checkActor("editor")

	upload := func(user, content string, replace bool) {
		t.Helper()
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		file, err := writer.CreateFormFile("file", "upload-actor.txt")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = file.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
		if replace {
			if err = writer.WriteField("replace_existing", "true"); err != nil {
				t.Fatal(err)
			}
		}
		if err = writer.Close(); err != nil {
			t.Fatal(err)
		}
		call(user, "POST", "/api/v1/datasets/a/documents", body.Bytes(), writer.FormDataContentType(), "team", 200)
	}
	upload("owner", "original", false)
	upload("editor", "updated", true)
	found := list("owner", "team/indexing?keywords=upload-actor")["tasks"].([]any)
	if len(found) != 1 || found[0].(map[string]any)["operator_name"] != "editor" {
		t.Fatalf("replacement actor %v", found)
	}
}
