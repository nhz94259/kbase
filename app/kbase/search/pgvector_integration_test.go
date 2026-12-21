//go:build integration

package search

import (
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"math/rand"
	"net/url"
	"os"
	"reflect"
	"sort"
	"testing"

	"github.com/jackc/pgx/v5"
	"ragflow/app/kbase/algorithms"
	"ragflow/app/kbase/core"
)

func TestPGVectorExactCandidatesAndScope(t *testing.T) {
	dsn := os.Getenv("WORKSPACE_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated pgvector PostgreSQL required")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	name := "kbase_vector_test_" + core.ID()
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
	app, err := core.Open(ctx, parsed.String(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Pool.Close)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := app.Pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	now := core.Now()
	exec("INSERT INTO users(id,account,nickname,password_hash,created_at) VALUES('u','u','owner','unused',$1)", now)
	exec("INSERT INTO teams(id,name,owner_id,created_at) VALUES('t','team','u',$1),('foreign','foreign','u',$1)", now)
	exec("INSERT INTO libraries(id,team_id,name,created_at,updated_at) VALUES('a','t','A',$1,$1),('b','t','B',$1,$1),('c','foreign','C',$1,$1)", now)
	exec("INSERT INTO documents(id,library_id,name,size,source_path,sha256,created_at,updated_at,published_revision) VALUES('a1','a','a1',1,'a1','a1',$1,$1,0),('a2','a','a2',1,'a2','a2',$1,$1,0),('b1','b','b1',1,'b1','b1',$1,$1,0),('c1','c','c1',1,'c1','c1',$1,$1,0)", now)
	vectors := map[string][]float32{}
	rng := rand.New(rand.NewSource(42))
	for _, doc := range []string{"a1", "a2", "b1", "c1"} {
		for i := 0; i < 75; i++ {
			id := fmt.Sprintf("%s-%03d", doc, i)
			vec := make([]float32, 128)
			var norm float64
			for j := range vec {
				vec[j] = float32(rng.NormFloat64())
				norm += float64(vec[j]) * float64(vec[j])
			}
			for j := range vec {
				vec[j] /= float32(math.Sqrt(norm))
			}
			if i < 15 { // identical vectors exercise deterministic ties
				vec = make([]float32, 128)
				vec[0] = 1
			}
			raw := make([]byte, 4*len(vec))
			for j, value := range vec {
				binary.LittleEndian.PutUint32(raw[4*j:], math.Float32bits(value))
			}
			exec("INSERT INTO chunks(id,document_id,ordinal,content,embedding,embedding_dim,embedding_model) VALUES($1,$2,$3,$4,kbase_vector_from_bytes($5,$6),$6,'model')", id, doc, i, "test text "+id, raw, len(vec))
			vectors[id] = vec
		}
	}
	// Verify byte storage conversion by reading the vector via the driver, not
	// through an implementation-specific text formatting round trip.
	var stored []float32
	if err := app.Pool.QueryRow(ctx, "SELECT embedding::real[] FROM chunks WHERE id='a1-020'").Scan(&stored); err != nil ||
		!reflect.DeepEqual(stored, vectors["a1-020"]) {
		t.Fatalf("float32 conversion mismatch: %v", err)
	}
	query := make([]float32, 128)
	query[0] = 1
	for _, tc := range []struct {
		name  string
		scope *recallScope
		count int
	}{
		{"one library", &recallScope{libraries: []string{"a"}}, 150},
		{"two libraries", &recallScope{libraries: []string{"a", "b"}}, 225},
		{"one document", &recallScope{libraries: []string{"a"}, documents: []string{"a2"}}, 75},
		{"other team document filter", &recallScope{libraries: []string{"a"}, documents: []string{"c1"}}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := app.Tx(ctx, false, func(tx pgx.Tx) error {
				rows, err := readRows(ctx, tx, tc.scope, query, "model")
				if err != nil {
					return err
				}
				if len(rows) != tc.count {
					t.Fatalf("got %d rows expected %d", len(rows), tc.count)
				}
				dense, err := refinedDense(ctx, tx, tc.scope, rows, query, "model")
				if err != nil {
					return err
				}
				exact := make([]float32, len(rows))
				want, got := make([]int, len(rows)), make([]int, len(rows))
				for i, row := range rows {
					exact[i], err = algorithms.Dot(query, vectors[row["id"].(string)])
					if err != nil {
						return err
					}
					want[i], got[i] = i, i
				}
				sort.SliceStable(want, func(i, j int) bool { return exact[want[i]] > exact[want[j]] })
				sort.SliceStable(got, func(i, j int) bool { return dense[got[i]] > dense[got[j]] })
				n := min(len(rows), algorithms.CandidateLimit)
				if !reflect.DeepEqual(want[:n], got[:n]) {
					t.Fatalf("candidate order changed: %v vs %v", want[:n], got[:n])
				}
				for _, i := range got[:n] {
					if dense[i] != exact[i] {
						t.Fatalf("dense score changed for %s", rows[i]["id"])
					}
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
