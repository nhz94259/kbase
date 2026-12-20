//go:build integration

package ingestion

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/search"
)

// Use a real isolated PostgreSQL schema and the production model HTTP client.
// Control responses only at the independent model service boundary so failure
// and lease recovery can be exercised deterministically.
func queueFixture(t *testing.T) (*Worker, *atomic.Int32, *atomic.Int32) {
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
	name := "kbase_go_queue_" + core.ID()
	if _, err = admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{name}.Sanitize()); err != nil {
		admin.Close(ctx)
		t.Fatal(err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	t.Cleanup(func() {
		_, err := admin.Exec(ctx, "DROP DATABASE "+pgx.Identifier{name}.Sanitize()+" WITH (FORCE)")
		if err != nil {
			t.Error(err)
		}
		admin.Close(ctx)
	})
	dir := t.TempDir()
	app, err := core.Open(ctx, u.String(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Pool.Close)
	for _, sub := range []string{"files", "images"} {
		if err = os.MkdirAll(filepath.Join(dir, sub), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, statement := range []string{
		"INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES('u','test','Test','unused','2026-01-01')",
		"INSERT INTO teams(id,name,owner_id,created_at) VALUES('t','Test','u','2026-01-01')",
		"INSERT INTO members(team_id,user_id,role) VALUES('t','u','owner')",
		"INSERT INTO libraries(id,team_id,name,created_at,updated_at) VALUES('l','t','Test','2026-01-01','2026-01-01')",
	} {
		if _, err = app.Pool.Exec(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	var calls, mode atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct{ Texts []string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "invalid", 400)
			return
		}
		call := calls.Add(1)
		if mode.Load() == 1 && call == 2 {
			w.WriteHeader(429)
			json.NewEncoder(w).Encode(map[string]any{"code": 429, "message": "capacity", "retryable": true, "retry_after": 0.05})
			return
		}
		if mode.Load() == 3 {
			time.Sleep(800 * time.Millisecond)
		}
		vectors := make([][]float32, len(body.Texts))
		for i := range vectors {
			vectors[i] = []float32{1, 0}
			if mode.Load() == 2 {
				vectors[i] = []float32{0, 0}
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"vectors": vectors}})
	}))
	t.Cleanup(model.Close)
	t.Setenv("WORKSPACE_EMBEDDING_SERVICE_URL", model.URL)
	t.Setenv("WORKSPACE_RERANK_SERVICE_URL", model.URL)
	t.Setenv("WORKSPACE_INTERNAL_TOKEN", "queue-fixture")
	t.Setenv("WORKSPACE_EMBEDDING_MODEL", "queue-model")
	t.Setenv("WORKSPACE_EMBEDDING_INDEX_VERSION", "")
	t.Setenv("WORKSPACE_INDEX_LEASE_SECONDS", "0.5")
	t.Setenv("WORKSPACE_INDEX_RETRY_BASE_SECONDS", "0.05")
	t.Setenv("WORKSPACE_INDEX_RETRY_MAX_SECONDS", "0.2")
	models, err := algorithms.NewModelClient()
	if err != nil {
		t.Fatal(err)
	}
	worker, err := NewWorker(app, models)
	if err != nil {
		t.Fatal(err)
	}
	worker.batchSize = 2
	return worker, &calls, &mode
}
func seedDocument(t *testing.T, w *Worker, id, value string) {
	t.Helper()
	file := id + ".txt"
	if err := os.WriteFile(filepath.Join(w.App.DataDir, "files", file), []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
	_, err := w.App.Pool.Exec(context.Background(), `INSERT INTO documents(id,library_id,name,size,source_path,sha256,ingestion_status,progress_msg,queued_at,revision,created_at,updated_at) VALUES($1,'l',$2,$3,$2,$4,'SCHEDULED','等待解析',$5,1,$6,$6)`, id, file, len(value), core.Hash(value), Epoch(), core.Now())
	if err != nil {
		t.Fatal(err)
	}
}
func readDocument(t *testing.T, w *Worker, id string) (string, int, int) {
	t.Helper()
	var status string
	var chunks, retry int
	if err := w.App.Pool.QueryRow(context.Background(), "SELECT ingestion_status,chunk_count,retry_count FROM documents WHERE id=$1", id).Scan(&status, &chunks, &retry); err != nil {
		t.Fatal(err)
	}
	return status, chunks, retry
}
func getTask(t *testing.T, w *Worker) *task {
	t.Helper()
	job, err := w.claim(context.Background())
	if err != nil || job == nil {
		t.Fatalf("claim: %v %v", job, err)
	}
	return job
}
func TestRetryCheckpointAndAtomicRevision(t *testing.T) {
	w, calls, mode := queueFixture(t)
	ctx := context.Background()
	seedDocument(t, w, "doc", strings.Repeat("设备故障排查。", 200))
	mode.Store(1)
	job := getTask(t, w)
	w.process(ctx, job)
	status, chunks, retry := readDocument(t, w, "doc")
	if status != "SCHEDULED" || chunks != 0 || retry != 1 {
		t.Fatalf("unexpected retry state %s %d %d", status, chunks, retry)
	}
	var checkpoints int
	if err := w.App.Pool.QueryRow(ctx, "SELECT count(*) FROM embedding_checkpoints WHERE document_id='doc'").Scan(&checkpoints); err != nil || checkpoints != 2 {
		t.Fatalf("checkpoint %d %v", checkpoints, err)
	}
	time.Sleep(100 * time.Millisecond)
	mode.Store(0)
	w.process(ctx, getTask(t, w))
	status, chunks, retry = readDocument(t, w, "doc")
	if status != "COMPLETED" || chunks < 3 || retry != 0 || calls.Load() != int32((chunks-2+1)/2+2) {
		t.Fatalf("resume: %s %d %d calls %d", status, chunks, retry, calls.Load())
	}
	// Old published vectors remain visible while the new revision is pending
	// and when a provider returns a permanent invalid vector.
	updated := "updated version"
	if err := os.WriteFile(filepath.Join(w.App.DataDir, "files", "doc-new.txt"), []byte(updated), 0600); err != nil {
		t.Fatal(err)
	}
	if err := w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "UPDATE documents SET revision=revision+1,source_path='doc-new.txt',size=$1,sha256=$2 WHERE id='doc'", len(updated), core.Hash(updated)); err != nil {
			return err
		}
		return Reset(ctx, tx, "doc", true)
	}); err != nil {
		t.Fatal(err)
	}
	_, retained, _ := readDocument(t, w, "doc")
	if retained != chunks {
		t.Fatal("published chunks disappeared while indexing")
	}
	mode.Store(2)
	w.process(ctx, getTask(t, w))
	status, retained, retry = readDocument(t, w, "doc")
	if status != "FAILED" || retained != chunks || retry != 0 {
		t.Fatalf("invalid vectors damaged prior revision: %s %d %d", status, retained, retry)
	}
	mode.Store(0)
	if err := w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		_, err := Schedule(ctx, tx, "l", w.Models.EmbeddingModel, []string{"doc"})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	w.process(ctx, getTask(t, w))
	status, retained, _ = readDocument(t, w, "doc")
	if status != "COMPLETED" || retained != 1 {
		t.Fatalf("manual retry: %s %d", status, retained)
	}
	var content string
	if err := w.App.Pool.QueryRow(ctx, "SELECT content FROM chunks WHERE document_id='doc'").Scan(&content); err != nil || content != updated {
		t.Fatalf("published content: %q %v", content, err)
	}
}

func TestExpiredLeaseAndConcurrentHeartbeat(t *testing.T) {
	w, _, mode := queueFixture(t)
	ctx := context.Background()
	seedDocument(t, w, "abandoned", "abandoned task")
	old := getTask(t, w)
	time.Sleep(600 * time.Millisecond)
	current := getTask(t, w)
	if current.Lease == old.Lease {
		t.Fatal("expired claim was not replaced")
	}
	if err := w.App.Tx(ctx, false, func(tx pgx.Tx) error { return owns(ctx, tx, old) }); err == nil {
		t.Fatal("old worker still owns task")
	}
	w.process(ctx, current)
	status, _, _ := readDocument(t, w, "abandoned")
	if status != "COMPLETED" {
		t.Fatal(status)
	}
	seedDocument(t, w, "slow", "long inference")
	seedDocument(t, w, "next", "concurrent document")
	mode.Store(3)
	slow := getTask(t, w)
	finished := make(chan struct{})
	go func() { defer close(finished); w.process(ctx, slow) }()
	time.Sleep(600 * time.Millisecond)
	next := getTask(t, w)
	if next.ID == slow.ID {
		t.Fatal("heartbeat failed to protect active worker")
	}
	w.process(ctx, next)
	<-finished
	for _, id := range []string{slow.ID, next.ID} {
		status, _, _ = readDocument(t, w, id)
		if status != "COMPLETED" {
			t.Fatalf("%s: %s", id, status)
		}
	}
}

func TestModelIdentityRebuild(t *testing.T) {
	w, _, _ := queueFixture(t)
	ctx := context.Background()
	seedDocument(t, w, "doc", "indexed model 1")
	w.process(ctx, getTask(t, w))
	t.Setenv("WORKSPACE_EMBEDDING_MODEL", "queue-model-v2")
	models, err := algorithms.NewModelClient()
	if err != nil {
		t.Fatal(err)
	}
	next, err := NewWorker(w.App, models)
	if err != nil {
		t.Fatal(err)
	}
	loop, cancel := context.WithCancel(ctx)
	next.Start(loop, 1)
	defer func() { cancel(); next.Wait() }()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		var count int
		err := w.App.Pool.QueryRow(ctx, "SELECT count(*) FROM chunks WHERE document_id='doc' AND embedding_model='queue-model-v2'").Scan(&count)
		if err != nil {
			t.Fatal(err)
		}
		if count == 1 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("changed model did not rebuild the document")
}

// Test the actual application processes, not just two Worker objects. The
// fixture model deliberately holds an RPC while the first process is killed.
func TestKilledApplicationContinuesOnAnotherReplica(t *testing.T) {
	binary := os.Getenv("KBASE_GO_TEST_BINARY")
	if binary == "" {
		t.Skip("built Go service binary required")
	}
	w, calls, mode := queueFixture(t)
	mode.Store(3)
	seedDocument(t, w, "process-lease", "durable worker failover")
	start := func() *exec.Cmd {
		cmd := exec.Command(binary, "-listen", "127.0.0.1:0", "-workers", "1")
		cmd.Env = append(os.Environ(), "WORKSPACE_DATABASE_URL="+w.App.Pool.Config().ConnConfig.ConnString(), "WORKSPACE_DATA_DIR="+w.App.DataDir)
		cmd.Stdout = io.Discard
		cmd.Stderr = io.Discard
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		return cmd
	}
	a := start()
	for deadline := time.Now().Add(15 * time.Second); calls.Load() == 0 && time.Now().Before(deadline); time.Sleep(25 * time.Millisecond) {
	}
	if calls.Load() == 0 {
		a.Process.Kill()
		a.Wait()
		t.Fatal("first process never claimed the document")
	}
	if err := a.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = a.Wait()
	b := start()
	defer func() { _ = b.Process.Signal(syscall.SIGTERM); _ = b.Wait() }()
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		status, count, _ := readDocument(t, w, "process-lease")
		if status == "COMPLETED" {
			if count != 1 || calls.Load() < 2 {
				t.Fatalf("recovery incomplete: chunks=%d calls=%d", count, calls.Load())
			}
			t.Log("killed application lease expired; second application published once")
			return
		}
	}
	t.Fatal("second application did not recover the killed application task")
}

// The ranking model boundary waits until the document revision has been
// atomically replaced. The actual Query service must reject its older snapshot.
type gatedRanking struct {
	entered chan struct{}
	release chan struct{}
}

func (g gatedRanking) EmbedQuery(context.Context, string) ([]float32, error) {
	return []float32{1, 0}, nil
}
func (g gatedRanking) Rerank(ctx context.Context, _ string, passages []string) ([]float32, error) {
	close(g.entered)
	select {
	case <-g.release:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	scores := make([]float32, len(passages))
	return scores, nil
}
func TestQueryRejectsChangedPublishedRevision(t *testing.T) {
	w, _, _ := queueFixture(t)
	ctx := context.Background()
	seedDocument(t, w, "doc", "old published knowledge")
	w.process(ctx, getTask(t, w))
	hash := core.Hash("fixture-library-token")
	_, err := w.App.Pool.Exec(ctx, "INSERT INTO library_tokens(id,library_id,name,token_hash,token_hint,created_by,created_at) VALUES('token','l','test',$1,'test','u',$2)", hash, core.Now())
	if err != nil {
		t.Fatal(err)
	}
	gate := gatedRanking{entered: make(chan struct{}), release: make(chan struct{})}
	service := search.Service{App: w.App, Models: gate, EmbeddingModel: w.Models.EmbeddingModel}
	result := make(chan error, 1)
	go func() { _, _, err := service.ForToken(ctx, hash, "t", "l", "knowledge", 5, nil); result <- err }()
	select {
	case <-gate.entered:
	case err := <-result:
		t.Fatalf("query did not reach model: %v", err)
	case <-time.After(5 * time.Second):
		t.Fatal("query did not reach model")
	}
	if err = os.WriteFile(filepath.Join(w.App.DataDir, "files", "doc-new.txt"), []byte("new knowledge"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "UPDATE documents SET revision=revision+1,source_path='doc-new.txt',size=13,sha256=$1 WHERE id='doc'", core.Hash("new knowledge")); err != nil {
			return err
		}
		return Reset(ctx, tx, "doc", true)
	}); err != nil {
		t.Fatal(err)
	}
	w.process(ctx, getTask(t, w))
	close(gate.release)
	select {
	case err := <-result:
		var fail *core.Error
		if !errors.As(err, &fail) || fail.Status != 409 {
			t.Fatalf("stale query was not rejected: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("query did not finish")
	}
}
func TestDelayedRetryDoesNotBlockNextDocument(t *testing.T) {
	w, calls, mode := queueFixture(t)
	ctx := context.Background()
	w.retryBase, w.retryMax = 3, 3
	seedDocument(t, w, "retry", strings.Repeat("测试文档。", 250))
	mode.Store(1)
	w.process(ctx, getTask(t, w))
	status, _, retry := readDocument(t, w, "retry")
	if status != "SCHEDULED" || retry != 1 || calls.Load() != 2 {
		t.Fatal("fixture did not enter retry wait")
	}
	seedDocument(t, w, "next", "ordinary document")
	mode.Store(0)
	next := getTask(t, w)
	if next.ID != "next" {
		t.Fatal("delayed retry blocked the next ready document")
	}
	w.process(ctx, next)
	status, _, _ = readDocument(t, w, "next")
	if status != "COMPLETED" {
		t.Fatal(status)
	}
}
