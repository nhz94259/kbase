//go:build integration

package documents

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDocumentHistoryRestore(t *testing.T) {
	app := indexTaskDatabase(t)
	ctx := context.Background()
	mux := http.NewServeMux()
	(&Service{App: app, EmbeddingModel: "test-model"}).Register(mux)
	call := func(user, team, method, path string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer "+user+"-token")
		req.Header.Set("X-Knowledge-Workspace-Team", team)
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s status %d expected %d: %s", method, path, res.Code, status, res.Body.String())
		}
		return res
	}
	data := func(res *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		var envelope struct{ Data map[string]any }
		if err := json.Unmarshal(res.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		return envelope.Data
	}
	base := "/api/v1/datasets/a/documents"
	legacy := data(call("viewer", "team", "GET", base+"/old/history", nil, 200))
	if len(legacy["records"].([]any)) != 1 {
		t.Fatalf("expected one migrated history snapshot: %v", legacy)
	}
	created := data(call("owner", "team", "POST", base+"/markdown", map[string]any{"title": "History"}, 200))
	id := created["id"].(string)
	doc := base + "/" + id
	markdown := doc + "/markdown"
	history := doc + "/history"
	save := func(user, text string, revision int) map[string]any {
		return data(call(user, "team", "PUT", markdown, map[string]any{"title": "History", "content": text, "revision": revision}, 200))
	}
	save("owner", "# First\nOLD", 1)
	if _, err := app.Pool.Exec(ctx, "UPDATE documents SET published_revision=revision,ingestion_status='COMPLETED',progress=1 WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	save("editor", "# Second\nNEW", 2)
	save("editor", "# Second\nNEW", 3) // unchanged content does not create a revision.
	records := data(call("viewer", "team", "GET", history, nil, 200))["records"].([]any)
	if len(records) != 3 || records[0].(map[string]any)["operator_name"] != "editor" ||
		records[1].(map[string]any)["published"] != true || records[1].(map[string]any)["operator_name"] != "owner" {
		t.Fatalf("incorrect history: %+v", records)
	}
	old := data(call("viewer", "team", "GET", history+"/2", nil, 200))
	if old["content"] != "# First\nOLD" {
		t.Fatalf("old snapshot content: %v", old)
	}
	if got := call("viewer", "team", "GET", history+"/2/download", nil, 200).Body.String(); got != "# First\nOLD" {
		t.Fatalf("unexpected immutable file: %q", got)
	}
	call("outsider", "foreign", "GET", history, nil, 403)
	call("outsider", "foreign", "GET", history+"/2/download", nil, 403)
	call("viewer", "team", "PATCH", history+"/2", map[string]any{"label": "release"}, 403)
	call("viewer", "team", "POST", history+"/2/restore", map[string]any{"current_revision": 3}, 403)
	call("owner", "team", "PATCH", history+"/2", map[string]any{"label": "release"}, 200)
	if got := data(call("viewer", "team", "GET", history+"/2", nil, 200))["label"]; got != "release" {
		t.Fatalf("version label %v", got)
	}
	call("owner", "team", "POST", history+"/2/restore", map[string]any{"current_revision": 2}, 409)
	call("owner", "team", "POST", history+"/3/restore", map[string]any{"current_revision": 3}, 409)
	if _, err := app.Pool.Exec(ctx, "INSERT INTO collaboration_presence(document_id,peer_id,user_id,name,expires_at) VALUES($1,'active','editor','Editor',$2)", id, float64(time.Now().Add(time.Minute).Unix())); err != nil {
		t.Fatal(err)
	}
	call("owner", "team", "POST", history+"/2/restore", map[string]any{"current_revision": 3}, 409)
	if _, err := app.Pool.Exec(ctx, "UPDATE collaboration_presence SET expires_at=0 WHERE document_id=$1", id); err != nil {
		t.Fatal(err)
	}
	restored := data(call("owner", "team", "POST", history+"/2/restore", map[string]any{"current_revision": 3}, 200))
	if restored["revision"] != float64(4) || restored["published_revision"] != float64(2) || restored["ingestion_status"] != "SCHEDULED" {
		t.Fatalf("restore did not schedule a new revision while preserving old index: %v", restored)
	}
	if got := data(call("viewer", "team", "GET", markdown, nil, 200))["content"]; got != "# First\nOLD" {
		t.Fatalf("restored body %v", got)
	}
	if got := data(call("viewer", "team", "GET", history+"/3", nil, 200))["content"]; got != "# Second\nNEW" {
		t.Fatalf("history overwritten: %v", got)
	}
	fresh := data(call("viewer", "team", "GET", history+"/4", nil, 200))
	if fresh["operator_name"] != "owner" || fresh["published"] != false || fresh["content"] != "# First\nOLD" || fresh["label"] != "" {
		t.Fatalf("incorrect restored snapshot %v", fresh)
	}
	call("owner", "team", "POST", history+"/2/restore", map[string]any{"current_revision": 3}, 409)
	// The actual worker marks the snapshot with published_revision atomically.
	if _, err := app.Pool.Exec(ctx, "UPDATE documents SET published_revision=revision,ingestion_status='COMPLETED' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	if got := data(call("viewer", "team", "GET", history+"/4", nil, 200))["published"]; got != true {
		t.Fatalf("published flag %v", got)
	}
	// Foreign document identifiers cannot be read via an authorized library route.
	call("viewer", "team", "GET", "/api/v1/datasets/b/documents/"+id+"/history", nil, 403)
}
