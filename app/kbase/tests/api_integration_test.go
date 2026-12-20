//go:build integration

package tests

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type client struct {
	base, token string
	t           *testing.T
}

func (c client) call(method, path string, body any, team string, want int) map[string]any {
	c.t.Helper()
	var source io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		source = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, c.base+path, source)
	if err != nil {
		c.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if team != "" {
		req.Header.Set("X-Knowledge-Workspace-Team", team)
	}
	resp, err := (&http.Client{Timeout: 90 * time.Second}).Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		c.t.Fatal(err)
	}
	if resp.StatusCode != want {
		c.t.Fatalf("%s %s: want %d got %d: %.300s", method, path, want, resp.StatusCode, raw)
	}
	var envelope map[string]any
	if err = json.Unmarshal(raw, &envelope); err != nil {
		c.t.Fatal(err)
	}
	return envelope
}
func (c client) login(account, password string) client {
	body := c.call("POST", "/api/v1/auth/login", map[string]string{"account": account, "password": password}, "", 200)
	c.token = body["data"].(map[string]any)["access_token"].(string)
	return c
}
func data(envelope map[string]any) map[string]any { return envelope["data"].(map[string]any) }
func TestTeamIsolationAcrossReplicas(t *testing.T) {
	base := os.Getenv("KBASE_GO_TEST_BASE_URL")
	password := os.Getenv("KBASE_GO_TEST_PASSWORD")
	if base == "" || password == "" {
		t.Skip("isolated Go acceptance service and password required")
	}
	admin := client{base: base, t: t}.login("admin", password)
	prefix := "/api/v1/knowledge-workspace"
	stamp := fmt.Sprint(time.Now().UnixNano())
	makeTeam := func(name string) string {
		return data(admin.call("POST", prefix+"/teams", map[string]string{"name": name + stamp}, "", 200))["id"].(string)
	}
	a, b := makeTeam("Go tenant A "), makeTeam("Go tenant B ")
	makeLibrary := func(team string) string {
		return data(admin.call("POST", prefix+"/teams/"+team+"/libraries", map[string]string{"name": "Scope " + stamp}, "", 200))["id"].(string)
	}
	al, bl := makeLibrary(a), makeLibrary(b)
	account := "go-reader-" + stamp
	member := data(admin.call("POST", prefix+"/teams/"+a+"/members", map[string]string{"account": account, "nickname": "Read-only fixture", "password": "fixture-password-123", "role": "reader"}, "", 200))
	reader := client{base: base, t: t}.login(account, "fixture-password-123")
	t.Run("reader cannot create library", func(t *testing.T) {
		reader.call("POST", prefix+"/teams/"+a+"/libraries", map[string]string{"name": "Denied"}, "", 403)
	})
	t.Run("reader cannot see team B", func(t *testing.T) { reader.call("GET", prefix+"/teams/"+b+"/libraries", nil, "", 403) })
	t.Run("reader cannot list other library documents", func(t *testing.T) { reader.call("GET", "/api/v1/datasets/"+bl+"/documents", nil, b, 403) })
	t.Run("forged team header denied", func(t *testing.T) { reader.call("GET", "/api/v1/datasets/"+al+"/documents", nil, b, 403) })
	t.Run("reader can read own library", func(t *testing.T) { reader.call("GET", "/api/v1/datasets/"+al+"/documents", nil, a, 200) })
	libraryPath := prefix + "/teams/" + a + "/libraries/" + al
	t.Run("reader cannot manage token", func(t *testing.T) {
		reader.call("POST", libraryPath+"/tokens", map[string]string{"name": "denied"}, "", 403)
	})
	tokenRow := data(admin.call("POST", libraryPath+"/tokens", map[string]any{"name": "test token", "expires_in_days": 30}, "", 200))
	external := client{base: base, token: tokenRow["token"].(string), t: t}
	t.Run("valid token query", func(t *testing.T) {
		external.call("POST", prefix+"/teams/"+a+"/query", map[string]any{"query": "测试", "dataset_ids": []string{al}}, "", 200)
	})
	t.Run("cross-team token query", func(t *testing.T) {
		external.call("POST", prefix+"/teams/"+b+"/query", map[string]any{"query": "测试", "dataset_ids": []string{bl}}, "", 403)
	})
	t.Run("multi library token denied", func(t *testing.T) {
		external.call("POST", prefix+"/teams/"+a+"/query", map[string]any{"query": "测试", "dataset_ids": []string{al, bl}}, "", 400)
	})
	t.Run("session token is not library token", func(t *testing.T) {
		admin.call("POST", prefix+"/teams/"+a+"/query", map[string]any{"query": "测试", "dataset_ids": []string{al}}, "", 401)
	})
	t.Run("token cannot list user profile", func(t *testing.T) { external.call("GET", "/api/v1/users/me", nil, "", 401) })
	t.Run("reader cannot compile", func(t *testing.T) {
		reader.call("POST", libraryPath+"/compilation", map[string]any{"document_id": "unknown", "kind": "mindmap"}, "", 403)
	})
	t.Run("cross-team compiler listing denied", func(t *testing.T) {
		reader.call("GET", prefix+"/teams/"+b+"/libraries/"+bl+"/compilation", nil, "", 403)
	})
	t.Run("library compilation overview scope", func(t *testing.T) {
		own := data(reader.call("GET", libraryPath+"/compilation/library", nil, "", 200))
		if own["indexed_documents"] != float64(0) {
			t.Fatalf("empty library compile coverage: %v", own)
		}
		reader.call("GET", prefix+"/teams/"+b+"/libraries/"+bl+"/compilation/library", nil, "", 403)
		external.call("GET", libraryPath+"/compilation/library", nil, "", 401)
	})

	t.Run("cross-team memory denied", func(t *testing.T) {
		reader.call("GET", prefix+"/teams/"+b+"/memory", nil, "", 403)
		reader.call("POST", prefix+"/teams/"+b+"/memory/query", map[string]string{"query": "测试"}, "", 403)
	})
	t.Run("cross-team agent denied", func(t *testing.T) {
		reader.call("GET", prefix+"/teams/"+b+"/agents/runs", nil, "", 403)
		reader.call("POST", prefix+"/teams/"+b+"/agents/run", map[string]any{"query": "测试", "dataset_ids": []string{bl}}, "", 403)
	})
	t.Run("cross-team source denied", func(t *testing.T) {
		reader.call("GET", prefix+"/teams/"+b+"/libraries/"+bl+"/sources", nil, "", 403)
		reader.call("POST", prefix+"/teams/"+b+"/libraries/"+bl+"/sources", map[string]string{"name": "Denied", "kind": "rss", "url": "https://example.org/rss"}, "", 403)
	})
	t.Run("MCP library scope", func(t *testing.T) {
		rpc := func(method string, params any) map[string]any {
			payload, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
			if err != nil {
				t.Fatal(err)
			}
			req, err := http.NewRequest("POST", base+"/mcp", bytes.NewReader(payload))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Authorization", "Bearer "+external.token)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "application/json, text/event-stream")
			req.Header.Set("MCP-Protocol-Version", "2025-03-26")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			var result map[string]any
			if err = json.NewDecoder(resp.Body).Decode(&result); err != nil || resp.StatusCode != 200 {
				t.Fatalf("MCP %s: %d %v", method, resp.StatusCode, err)
			}
			return result["result"].(map[string]any)
		}
		init := rpc("initialize", map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{}, "clientInfo": map[string]string{"name": "scope test", "version": "1"}})
		if init["protocolVersion"] == nil {
			t.Fatal("MCP initialization failed")
		}
		tools := rpc("tools/list", map[string]any{})
		if len(tools["tools"].([]any)) < 3 {
			t.Fatal("MCP tools missing")
		}
		foreign := rpc("tools/call", map[string]any{"name": "ragflow_retrieval", "arguments": map[string]any{"dataset_ids": []string{bl}, "question": "测试", "page": 1, "page_size": 5}})
		if foreign["isError"] != true {
			t.Fatal("MCP token escaped its library")
		}
	})
	admin.call("PATCH", prefix+"/teams/"+a+"/members/"+member["id"].(string), map[string]string{"role": "normal"}, "", 200)
	t.Run("editor creates document and group", func(t *testing.T) {
		reader.call("POST", "/api/v1/datasets/"+al+"/groups", map[string]string{"name": "Fixture"}, a, 200)
		row := data(reader.call("POST", "/api/v1/datasets/"+al+"/documents/markdown", map[string]string{"title": "Guide", "parent_path": "Fixture"}, a, 200))
		id := row["id"].(string)
		reader.call("PUT", "/api/v1/datasets/"+al+"/documents/"+id+"/markdown", map[string]any{"title": "Guide", "content": "知识库权限验证", "revision": row["revision"]}, a, 200)
		reader.call("POST", "/api/v1/datasets/"+al+"/documents/"+id+"/comments", map[string]string{"content": "测试评论"}, a, 200)
		reader.call("PUT", "/api/v1/datasets/"+al+"/documents/"+id+"/like", map[string]bool{"liked": true}, a, 200)
		reader.call("GET", "/api/v1/datasets/"+al+"/documents/"+id+"/discussion", nil, a, 200)
		reader.call("GET", "/api/v1/datasets/"+al+"/documents/"+id+"/markdown", nil, b, 403)
	})
	admin.call("DELETE", libraryPath+"/tokens/"+tokenRow["id"].(string), nil, "", 200)
	t.Run("revocation rechecked", func(t *testing.T) {
		external.call("POST", prefix+"/teams/"+a+"/query", map[string]any{"query": "测试", "dataset_ids": []string{al}}, "", 401)
	})
	reader.call("POST", "/api/v1/auth/logout", nil, "", 200)
	reader.call("GET", "/api/v1/users/me", nil, "", 401)
}
func TestMCPTokenAuthentication(t *testing.T) {
	base := os.Getenv("KBASE_GO_TEST_BASE_URL")
	if base == "" {
		t.Skip("isolated Go acceptance service required")
	}
	req, err := http.NewRequest("POST", base+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 401 {
		t.Fatalf("unauthenticated MCP: %d", resp.StatusCode)
	}
}

func TestPDFImageRecallAndTokenScope(t *testing.T) {
	base, password := os.Getenv("KBASE_GO_TEST_BASE_URL"), os.Getenv("KBASE_GO_TEST_PASSWORD")
	if base == "" || password == "" {
		t.Skip("isolated Go acceptance service and password required")
	}
	admin := client{base: base, t: t}.login("admin", password)
	prefix := "/api/v1/knowledge-workspace"
	stamp := fmt.Sprint(time.Now().UnixNano())
	team := data(admin.call("POST", prefix+"/teams", map[string]string{"name": "PDF fixture " + stamp}, "", 200))["id"].(string)
	root := prefix + "/teams/" + team
	createLibrary := func(name string) string {
		return data(admin.call("POST", root+"/libraries", map[string]string{"name": name}, "", 200))["id"].(string)
	}
	lib, other := createLibrary("Image source"), createLibrary("Other library")
	raw, err := os.ReadFile("../../../internal/deepdoc/parser/pdf/pdfium/testdata/embedded-image.pdf")
	if err != nil {
		t.Fatal(err)
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "embedded-image.pdf")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = part.Write(raw); err != nil {
		t.Fatal(err)
	}
	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}
	docPath := "/api/v1/datasets/" + lib + "/documents"
	req, err := http.NewRequest("POST", base+docPath, &body)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+admin.token)
	req.Header.Set("X-Knowledge-Workspace-Team", team)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var uploaded struct{ Data []struct{ ID string } }
	if err = json.NewDecoder(resp.Body).Decode(&uploaded); err != nil || resp.StatusCode != 200 || len(uploaded.Data) != 1 {
		t.Fatalf("upload failed: %d %v", resp.StatusCode, err)
	}
	doc := uploaded.Data[0].ID
	var completed bool
	for deadline := time.Now().Add(2 * time.Minute); time.Now().Before(deadline); time.Sleep(time.Second) {
		list := data(admin.call("GET", docPath, nil, team, 200))
		for _, value := range list["docs"].([]any) {
			row := value.(map[string]any)
			if row["id"] != doc {
				continue
			}
			if row["ingestion_status"] == "FAILED" {
				t.Fatalf("PDF ingestion failed: %v", row["progress_msg"])
			}
			if row["ingestion_status"] == "COMPLETED" {
				if row["image_count"].(float64) < 1 {
					t.Fatal("image was not indexed")
				}
				completed = true
			}
		}
		if completed {
			break
		}
	}
	if !completed {
		t.Fatal("PDF ingestion timed out")
	}
	createToken := func(library string) map[string]any {
		return data(admin.call("POST", root+"/libraries/"+library+"/tokens", map[string]string{"name": "PDF test"}, "", 200))
	}
	token, foreign := createToken(lib), createToken(other)
	defer admin.call("DELETE", root+"/libraries/"+lib+"/tokens/"+token["id"].(string), nil, "", 200)
	defer admin.call("DELETE", root+"/libraries/"+other+"/tokens/"+foreign["id"].(string), nil, "", 200)
	user := client{base: base, token: token["token"].(string), t: t}
	result := data(user.call("POST", root+"/query", map[string]any{"query": "R100 warranty 12 months", "dataset_ids": []string{lib}, "top_k": 5}, "", 200))
	var imageID string
	for _, value := range result["results"].([]any) {
		hit := value.(map[string]any)
		refs, _ := hit["image_refs"].([]any)
		if len(refs) == 0 {
			continue
		}
		ref := refs[0].(map[string]any)
		positions, _ := ref["positions"].([]any)
		if hit["document_id"] != doc || ref["page"] != float64(1) || len(positions) == 0 {
			t.Fatalf("missing image location: %v", ref)
		}
		imageID = ref["image_id"].(string)
		break
	}
	if imageID == "" {
		t.Fatal("query did not recall embedded image")
	}
	t.Log("PDF indexed and recalled image with page and coordinates")
	for _, check := range []struct {
		key    string
		status int
	}{{token["token"].(string), 200}, {foreign["token"].(string), 404}} {
		req, err := http.NewRequest("GET", base+prefix+"/images/"+imageID, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+check.key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != check.status {
			t.Fatalf("image scope returned %d, expected %d", res.StatusCode, check.status)
		}
	}
}
