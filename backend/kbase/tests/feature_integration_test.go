//go:build integration

package tests

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

const workspacePrefix = "/api/v1/knowledge-workspace/teams"

func fixture(t *testing.T) (client, string, string) {
	t.Helper()
	base, password := os.Getenv("KBASE_GO_TEST_BASE_URL"), os.Getenv("KBASE_GO_TEST_PASSWORD")
	if base == "" || password == "" {
		t.Skip("isolated Go acceptance service required")
	}
	admin := client{base: base, t: t}.login("admin", password)
	team := data(admin.call("POST", workspacePrefix, map[string]string{"name": "Regression " + fmt.Sprint(time.Now().UnixNano())}, "", 200))["id"].(string)
	library := data(admin.call("POST", workspacePrefix+"/"+team+"/libraries", map[string]string{"name": "Fixture"}, "", 200))["id"].(string)
	return admin, team, library
}
func waitIndexed(t *testing.T, c client, team, library, id string) map[string]any {
	t.Helper()
	for deadline := time.Now().Add(90 * time.Second); time.Now().Before(deadline); time.Sleep(250 * time.Millisecond) {
		rows := data(c.call("GET", "/api/v1/datasets/"+library+"/documents", nil, team, 200))["docs"].([]any)
		for _, v := range rows {
			row := v.(map[string]any)
			if row["id"] != id {
				continue
			}
			if row["ingestion_status"] == "FAILED" {
				t.Fatalf("failed indexing: %v", row["progress_msg"])
			}
			if row["ingestion_status"] == "COMPLETED" {
				return row
			}
		}
	}
	t.Fatal("indexing timed out")
	return nil
}

func uploadText(t *testing.T, c client, team, library, name, content string, replace bool, want int) map[string]any {
	t.Helper()
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	if err := w.WriteField("replace_existing", fmt.Sprint(replace)); err != nil {
		t.Fatal(err)
	}
	part, err := w.CreateFormFile("file", name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write([]byte(content)); err != nil {
		t.Fatal(err)
	}
	w.Close()
	req, err := http.NewRequest("POST", c.base+"/api/v1/datasets/"+library+"/documents", &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", w.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("X-Knowledge-Workspace-Team", team)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != want {
		t.Fatalf("upload status %d want %d", res.StatusCode, want)
	}
	if want != 200 {
		return nil
	}
	var envelope struct{ Data []map[string]any }
	if err = json.NewDecoder(res.Body).Decode(&envelope); err != nil || len(envelope.Data) != 1 {
		t.Fatalf("upload response %v %v", envelope, err)
	}
	return envelope.Data[0]
}

func TestDocumentReplacementDirectoryAndEvaluation(t *testing.T) {
	admin, team, library := fixture(t)
	prefix := workspacePrefix + "/" + team
	docPath := "/api/v1/datasets/" + library + "/documents"
	admin.call("POST", prefix+"/libraries", map[string]string{"name": " Fixture "}, "", 409)
	doc := uploadText(t, admin, team, library, "guide.txt", "产品保修十二个月。", false, 200)
	id := doc["id"].(string)
	waitIndexed(t, admin, team, library, id)
	dup := uploadText(t, admin, team, library, "guide.txt", "产品保修十二个月。", false, 200)
	if dup["id"] != id || dup["revision"] != doc["revision"] {
		t.Fatal("duplicate changed revision")
	}
	uploadText(t, admin, team, library, "guide.txt", "新的保修条款。", false, 409)
	replacement := uploadText(t, admin, team, library, "guide.txt", "设备保修期限为二十四个月。", true, 200)
	if replacement["id"] != id || replacement["revision"] != float64(1) {
		t.Fatal("replacement changed document identity")
	}
	waitIndexed(t, admin, team, library, id)
	admin.call("POST", "/api/v1/datasets/"+library+"/groups", map[string]string{"name": "甲"}, team, 200)
	admin.call("POST", "/api/v1/datasets/"+library+"/groups", map[string]string{"name": "乙"}, team, 200)
	admin.call("PATCH", "/api/v1/datasets/"+library+"/directory/move", map[string]any{"node_id": "d:" + id, "parent_path": "甲", "ordered_ids": []string{"d:" + id}}, team, 200)
	admin.call("PATCH", "/api/v1/datasets/"+library+"/directory/move", map[string]any{"node_id": "g:甲", "parent_path": "乙", "ordered_ids": []string{"g:乙/甲"}}, team, 200)
	list := data(admin.call("GET", docPath, nil, team, 200))
	if list["docs"].([]any)[0].(map[string]any)["parent_path"] != "乙/甲" {
		t.Fatal("directory group move did not move children")
	}
	evaluation := data(admin.call("POST", prefix+"/evaluations", map[string]any{"query": "保修期限是多少", "dataset_ids": []string{library}}, "", 200))
	if len(evaluation["results"].([]any)) == 0 {
		t.Fatal("evaluation returned no results")
	}
	recordID := evaluation["id"].(string)
	history := admin.call("GET", prefix+"/evaluations", nil, "", 200)["data"].([]any)
	if len(history) != 0 {
		t.Fatal("unsaved evaluation visible in history")
	}
	admin.call("PATCH", prefix+"/evaluations/"+recordID, map[string]bool{"saved": true}, "", 200)
	history = admin.call("GET", prefix+"/evaluations", nil, "", 200)["data"].([]any)
	if len(history) != 1 {
		t.Fatal("saved evaluation was not persisted")
	}
	account := "reader-" + fmt.Sprint(time.Now().UnixNano())
	member := data(admin.call("POST", prefix+"/members", map[string]string{"account": account, "nickname": "Reader", "password": "fixture-password-123", "role": "reader"}, "", 200))
	reader := client{base: admin.base, t: t}.login(account, "fixture-password-123")
	reader.call("POST", docPath+"/reindex", nil, team, 403)
	reader.call("POST", docPath+"/"+id+"/comments", map[string]string{"content": "deny"}, team, 403)
	reader.call("PUT", docPath+"/"+id+"/like", map[string]bool{"liked": true}, team, 403)
	admin.call("POST", prefix+"/libraries/"+library+"/members", map[string]string{"account": account, "role": "normal"}, "", 200)
	comment := data(reader.call("POST", docPath+"/"+id+"/comments", map[string]string{"content": "测试讨论"}, team, 200))
	for i := 0; i < 2; i++ {
		reader.call("PUT", docPath+"/"+id+"/like", map[string]bool{"liked": true}, team, 200)
	}
	discussion := data(admin.call("GET", docPath+"/"+id+"/discussion", nil, team, 200))
	if discussion["comment_count"] != float64(1) || discussion["like_count"] != float64(1) {
		t.Fatal("discussion idempotence failed")
	}
	admin.call("DELETE", docPath+"/"+id+"/comments/"+comment["id"].(string), nil, team, 200)
	admin.call("PATCH", prefix+"/libraries/"+library+"/members/"+member["id"].(string), map[string]any{"role": nil}, "", 200)
	reader.call("POST", "/api/v1/datasets/"+library+"/groups", map[string]string{"name": "Denied"}, team, 403)
	reader.call("GET", docPath, nil, team, 200)
	if len(reader.call("GET", prefix+"/evaluations", nil, "", 200)["data"].([]any)) != 0 {
		t.Fatal("evaluation history leaked to other user")
	}
}

func TestWorkflowAndMemoryManagement(t *testing.T) {
	admin, team, library := fixture(t)
	root := workspacePrefix + "/" + team
	path := root + "/agents/workflows"
	nodes := []map[string]any{{"id": "start", "kind": "start"}, {"id": "condition", "kind": "condition"}, {"id": "found", "kind": "output"}, {"id": "empty", "kind": "output"}}
	edges := []map[string]string{{"source": "start", "target": "condition"}, {"source": "condition", "target": "found", "branch": "hit"}, {"source": "condition", "target": "empty", "branch": "empty"}}
	body := map[string]any{"name": "Flow", "dataset_ids": []string{library}, "nodes": nodes, "edges": edges}
	flow := data(admin.call("POST", path, body, "", 200))
	id := flow["id"].(string)
	body["revision"] = flow["revision"]
	body["name"] = "Updated flow"
	admin.call("PUT", path+"/"+id, body, "", 200)
	admin.call("PUT", path+"/"+id, body, "", 409)
	result := data(admin.call("POST", path+"/"+id+"/run", map[string]string{"query": "No matching document"}, "", 200))
	steps := result["steps"].([]any)
	if len(steps) != 3 || steps[2].(map[string]any)["node_id"] != "empty" {
		t.Fatal("native workflow branch incorrect")
	}
	body["edges"] = []map[string]string{{"source": "start", "target": "condition"}, {"source": "condition", "target": "found", "branch": "hit"}, {"source": "condition", "target": "start", "branch": "empty"}}
	admin.call("POST", path, body, "", 422)
	admin.call("DELETE", path+"/"+id, nil, "", 200)
	memory := data(admin.call("POST", root+"/memory", map[string]string{"text": "R100 的保修期十二个月。"}, "", 200))
	mid := memory["id"].(string)
	admin.call("PUT", root+"/memory/"+mid, map[string]string{"text": "R100 的保修期二十四个月。"}, "", 200)
	matches := admin.call("POST", root+"/memory/query", map[string]string{"query": "R100 保修时间"}, "", 200)["data"].([]any)
	if len(matches) != 1 || matches[0].(map[string]any)["text"] != "R100 的保修期二十四个月。" {
		t.Fatal("memory revision not recalled")
	}
	admin.call("DELETE", root+"/memory/"+mid, nil, "", 200)
	if len(admin.call("GET", root+"/memory", nil, "", 200)["data"].([]any)) != 0 {
		t.Fatal("deleted memory remained visible")
	}
}
func TestSourceRegistryRealSyncAndSchedule(t *testing.T) {
	host := os.Getenv("KBASE_GO_TEST_SOURCE_URL")
	if host == "" {
		t.Skip("local RSS and JSON fixture URL required")
	}
	admin, team, library := fixture(t)
	path := workspacePrefix + "/" + team + "/libraries/" + library + "/sources"
	catalog := admin.call("GET", path+"/catalog", nil, "", 200)["data"].([]any)
	if len(catalog) < 35 {
		t.Fatalf("missing connector registry %d", len(catalog))
	}
	source := map[string]any{"name": "RSS fixture", "kind": "rss", "config": map[string]any{"feed_url": host + "/feed.xml"}, "interval_seconds": 60}
	admin.call("POST", path+"/test", source, "", 200)
	row := data(admin.call("POST", path, source, "", 200))
	id := row["id"].(string)
	first := data(admin.call("POST", path+"/"+id+"/sync", map[string]any{}, "", 200))
	if first["created"] != float64(2) {
		t.Fatalf("RSS import: %v", first)
	}
	second := data(admin.call("POST", path+"/"+id+"/sync", map[string]any{}, "", 200))
	if second["unchanged"] != float64(2) {
		t.Fatalf("RSS repeat: %v", second)
	}
	rest := map[string]any{"name": "REST fixture", "kind": "rest_api", "config": map[string]any{"url": host + "/records.json", "items_path": "items", "id_field": "id", "content_fields": []string{"title", "content"}}}
	admin.call("POST", path+"/test", rest, "", 200)
	restID := data(admin.call("POST", path, rest, "", 200))["id"].(string)
	imported := data(admin.call("POST", path+"/"+restID+"/sync", map[string]any{}, "", 200))
	if imported["created"] != float64(2) {
		t.Fatalf("REST import: %v", imported)
	}
	// The persisted scheduler is shared by all running app replicas. Only one
	// execution may complete after the one-minute interval.
	var scheduled bool
	for deadline := time.Now().Add(85 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Second) {
		rows := admin.call("GET", path+"/"+id+"/runs", nil, "", 200)["data"].([]any)
		if len(rows) >= 3 && rows[0].(map[string]any)["status"] == "completed" {
			if len(rows) != 3 {
				t.Fatalf("duplicate scheduler runs: %d", len(rows))
			}
			scheduled = true
			break
		}
	}
	admin.call("PATCH", path+"/"+id, map[string]any{"name": "RSS fixture", "interval_seconds": 0}, "", 200)
	if !scheduled {
		t.Fatal("scheduled source did not run")
	}
	admin.call("DELETE", path+"/"+id, nil, "", 200)
	admin.call("DELETE", path+"/"+restID, nil, "", 200)
}

func TestSessionHashExpiryAndAccountNormalization(t *testing.T) {
	dsn := os.Getenv("KBASE_GO_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated acceptance database required")
	}
	admin, team, _ := fixture(t)
	account := "case" + fmt.Sprint(time.Now().UnixNano())
	row := data(admin.call("POST", workspacePrefix+"/"+team+"/members", map[string]string{"account": "  " + strings.ToUpper(account) + "  ", "nickname": "Test account", "password": "fixture-password-123", "role": "reader"}, "", 200))
	if row["account"] != account {
		t.Fatal("account normalization changed")
	}
	user := client{base: admin.base, t: t}.login(account, "fixture-password-123")
	user.call("PATCH", "/api/v1/users/me", map[string]string{"nickname": "Updated"}, "", 200)
	self := data(user.call("GET", "/api/v1/users/me", nil, "", 200))
	if self["nickname"] != "Updated" {
		t.Fatal("profile update not saved")
	}
	ctx := context.Background()
	db, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(ctx)
	hash := sha256.Sum256([]byte(user.token))
	var stored, password string
	if err = db.QueryRow(ctx, "SELECT token_hash FROM sessions WHERE user_id=$1", row["id"]).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != hex.EncodeToString(hash[:]) || stored == user.token {
		t.Fatal("session token stored without hashing")
	}
	if err = db.QueryRow(ctx, "SELECT password_hash FROM users WHERE id=$1", row["id"]).Scan(&password); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(password, "pbkdf2_sha256$") || strings.Contains(password, "fixture-password-123") {
		t.Fatal("password hash invalid")
	}
	if _, err = db.Exec(ctx, "UPDATE sessions SET expires_at=$1 WHERE token_hash=$2", time.Now().UTC().Add(-time.Minute).Format(time.RFC3339), stored); err != nil {
		t.Fatal(err)
	}
	user.call("GET", "/api/v1/users/me", nil, "", 401)
	user = client{base: admin.base, t: t}.login(account, "fixture-password-123")
	user.call("POST", "/api/v1/auth/logout", nil, "", 200)
	user.call("GET", "/api/v1/users/me", nil, "", 401)
}
