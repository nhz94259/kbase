//go:build manual

package search

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"reflect"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/algorithms"
	"ragflow/app/kbase/core"
)

// Run only against the isolated, fully indexed corpus created by pgvector_load.py.
// Query vectors are produced by the real configured model before the timed
// database/CPU phase; full HTTP inference load is measured separately.
func TestPGVectorCandidate10QPS(t *testing.T) {
	dsn, fixturePath := os.Getenv("WORKSPACE_DATABASE_URL"), os.Getenv("KBASE_VECTOR_FIXTURE")
	if dsn == "" || fixturePath == "" {
		t.Skip("isolated workload database and fixture required")
	}
	var fixture struct {
		Team, Library, Token string
	}
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	app, err := core.Open(ctx, dsn, os.Getenv("WORKSPACE_DATA_DIR"))
	if err != nil {
		t.Fatal(err)
	}
	defer app.Pool.Close()
	model, err := algorithms.NewModelClient()
	if err != nil {
		t.Fatal(err)
	}
	scope := &recallScope{libraries: []string{fixture.Library}}
	type prepared struct {
		query  string
		vector []float32
		order  []int
	}
	var queries []prepared
	for i := 1; i <= 1000; i += 50 {
		query := fmt.Sprintf("KB-%04d 型设备服务编号 %d 的售后申请需要哪些材料？", i, i+32000)
		vec, err := algorithms.QueryVector(ctx, model, query)
		if err != nil {
			t.Fatal(err)
		}
		queries = append(queries, prepared{query: query, vector: vec})
	}
	var corpus int
	candidate := func(ctx context.Context, q prepared, verify bool) ([]int, error) {
		var rows []core.Row
		var dense, exact []float32
		err := app.Tx(ctx, false, func(tx pgx.Tx) error {
			if _, err := core.RequireLibraryToken(ctx, tx, core.Hash(fixture.Token), fixture.Team, fixture.Library); err != nil {
				return err
			}
			var err error
			rows, err = readRows(ctx, tx, scope, q.vector, model.EmbeddingModel)
			if err != nil {
				return err
			}
			dense, err = refinedDense(ctx, tx, scope, rows, q.vector, model.EmbeddingModel)
			if err != nil {
				return err
			}
			if !verify {
				return nil
			}
			exact = make([]float32, len(rows))
			full, err := tx.Query(ctx, "SELECT c.id,c.embedding::real[]"+publishedScope+" ORDER BY l.id,d.id,c.ordinal,c.id", scope.libraries, scope.documents)
			if err != nil {
				return err
			}
			defer full.Close()
			i := 0
			for full.Next() {
				var id string
				var embedding []float32
				if err = full.Scan(&id, &embedding); err != nil {
					return err
				}
				if i >= len(rows) || id != rows[i]["id"].(string) {
					return fmt.Errorf("corpus order changed")
				}
				exact[i], err = algorithms.Dot(q.vector, embedding)
				if err != nil {
					return err
				}
				i++
			}
			if err = full.Err(); err != nil {
				return err
			}
			if i != len(rows) {
				return fmt.Errorf("corpus size changed")
			}
			return nil
		})
		if err != nil {
			return nil, err
		}
		texts := make([]string, len(rows))
		for i, row := range rows {
			if row["library_id"] != fixture.Library {
				return nil, fmt.Errorf("wrong vector group")
			}
			texts[i] = row["content"].(string)
		}
		order := algorithms.HybridCandidates(q.query, dense, texts)
		if verify {
			corpus = len(rows)
			if !reflect.DeepEqual(order, algorithms.HybridCandidates(q.query, exact, texts)) {
				return nil, fmt.Errorf("legacy candidate order changed")
			}
		}
		return order, nil
	}
	for i := range queries {
		queries[i].order, err = candidate(ctx, queries[i], true)
		if err != nil {
			t.Fatal(err)
		}
	}
	const total = 300
	const rate = 10
	var durations []float64
	var failures int
	var mutex sync.Mutex
	var group sync.WaitGroup
	start := time.Now()
	for i := 0; i < total; i++ {
		due := start.Add(time.Duration(i) * time.Second / rate)
		time.Sleep(time.Until(due))
		q := queries[i%len(queries)]
		group.Add(1)
		go func() {
			defer group.Done()
			begin := time.Now()
			order, err := candidate(ctx, q, false)
			duration := time.Since(begin).Seconds()
			mutex.Lock()
			defer mutex.Unlock()
			durations = append(durations, duration)
			if err != nil || !reflect.DeepEqual(order, q.order) {
				failures++
			}
		}()
	}
	group.Wait()
	elapsed := time.Since(start).Seconds()
	sort.Float64s(durations)
	pct := func(p float64) float64 { return durations[int(math.Ceil(float64(len(durations))*p))-1] }
	result := map[string]any{
		"chunks": corpus, "legacy_candidate_matches": len(queries), "requests": total, "failures": failures, "target_qps": rate,
		"completed_qps": float64(total-failures) / elapsed, "elapsed_s": elapsed, "p50_s": pct(.5), "p95_s": pct(.95), "p99_s": pct(.99),
	}
	data, err := json.MarshalIndent(result, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	t.Log(string(data))
	if filename := os.Getenv("KBASE_VECTOR_CANDIDATE_RESULT"); filename != "" {
		if err = os.WriteFile(filename, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if failures != 0 {
		t.Fatalf("%d candidate queries failed or changed results", failures)
	}
}
