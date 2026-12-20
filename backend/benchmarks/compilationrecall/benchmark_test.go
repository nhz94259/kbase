//go:build integration

package compilationrecall

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"ragflow/backend/kbase/algorithms"
	compiler "ragflow/internal/ingestion/component/knowledge_compiler/common"
)

type question struct {
	ID               string   `json:"id"`
	Query            string   `json:"query"`
	Set              string   `json:"set"`
	AcceptedSources  []string `json:"accepted_sources"`
	RequiredSources  []string `json:"required_sources"`
	PrimarySource    string   `json:"primary_source"`
	ExpectedEvidence string   `json:"expected_evidence"`
}

type product struct {
	Kind    string
	Content string
	Vector  []float32
	Meta    struct {
		Name       string `json:"name"`
		EntityType string `json:"entity_type"`
		From       string `json:"from"`
		To         string `json:"to"`
	}
}

type document struct {
	ID       string
	Name     string
	SourceID string `json:"source_id"`
	Text     string
	Products []product
}

type graphSource struct {
	DocumentID string `json:"document_id"`
}

type graphEntity struct {
	Slug string
	Name string
	Type string
}

type graphRelation struct {
	From    string
	To      string
	Sources []graphSource
}

type corpus struct {
	Base      string
	TeamID    string `json:"team_id"`
	LibraryID string `json:"library_id"`
	Cases     []question
	Documents []document
	Graph     struct {
		Entities  []graphEntity
		Relations []graphRelation
	}
}

type indexRow struct {
	documentID string
	text       string
	vector     []float32
	quotes     []string
	seeds      []string
}

type candidateIndex struct {
	rows    []indexRow
	texts   []string
	vectors [][]float32
}

func (i *candidateIndex) add(row indexRow) {
	i.rows = append(i.rows, row)
	i.texts = append(i.texts, row.text)
	i.vectors = append(i.vectors, row.vector)
}

type hit struct {
	DocumentID   string  `json:"document_id"`
	DocumentName string  `json:"document_name"`
	SourceID     string  `json:"source_id"`
	Score        float64 `json:"score"`
	Context      string  `json:"context"`
	RawFallback  bool    `json:"raw_fallback,omitempty"`
}

type result struct {
	Strategy      string  `json:"strategy"`
	Seconds       float64 `json:"retrieval_seconds"`
	Hits          []hit   `json:"hits"`
	CandidateDocs int     `json:"candidate_documents,omitempty"`
	GraphAdded    int     `json:"graph_added,omitempty"`
}

func entityKey(name, kind string) string {
	return normalize(kind) + "\x00" + normalize(name)
}

func normalize(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(value), " "))
}

func buildIndexes(fixture corpus) (candidateIndex, candidateIndex, error) {
	var tree, graph candidateIndex
	slugs := make(map[string]string)
	for _, entity := range fixture.Graph.Entities {
		slugs[entityKey(entity.Name, entity.Type)] = entity.Slug
	}
	for _, doc := range fixture.Documents {
		local := make(map[string]string)
		for _, product := range doc.Products {
			if product.Kind != "entity" {
				continue
			}
			name := normalize(product.Meta.Name)
			slug := slugs[entityKey(product.Meta.Name, product.Meta.EntityType)]
			if existing, ok := local[name]; ok && existing != slug {
				local[name] = ""
			} else {
				local[name] = slug
			}
		}
		for _, product := range doc.Products {
			var payload map[string]any
			if err := json.Unmarshal([]byte(product.Content), &payload); err != nil {
				return tree, graph, err
			}
			row := indexRow{documentID: doc.ID, text: compiler.PayloadDescription(payload, nil), vector: product.Vector}
			if product.Kind == "claim" {
				var evidence struct {
					Evidence []struct{ Quote string }
				}
				if err := json.Unmarshal([]byte(product.Content), &evidence); err != nil {
					return tree, graph, err
				}
				for _, item := range evidence.Evidence {
					if strings.Contains(doc.Text, item.Quote) && item.Quote != "" {
						row.quotes = append(row.quotes, item.Quote)
					}
				}
				if len(row.quotes) > 0 {
					tree.add(row)
				}
			} else {
				if product.Kind == "entity" {
					row.seeds = []string{slugs[entityKey(product.Meta.Name, product.Meta.EntityType)]}
				} else {
					row.seeds = []string{local[normalize(product.Meta.From)], local[normalize(product.Meta.To)]}
				}
				graph.add(row)
			}
		}
	}
	return tree, graph, nil
}

func uniqueDocuments(index candidateIndex, ranked []algorithms.Ranked) []string {
	seen := make(map[string]bool)
	var ids []string
	for _, item := range ranked {
		id := index.rows[item.Index].documentID
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	return ids
}

func evidenceByDocument(index candidateIndex, ranked []algorithms.Ranked) map[string][]string {
	result := make(map[string][]string)
	seen := make(map[string]map[string]bool)
	for _, item := range ranked {
		row := index.rows[item.Index]
		if seen[row.documentID] == nil {
			seen[row.documentID] = make(map[string]bool)
		}
		for _, quote := range row.quotes {
			if len(result[row.documentID]) == 3 {
				break
			}
			if !seen[row.documentID][quote] {
				seen[row.documentID][quote] = true
				result[row.documentID] = append(result[row.documentID], quote)
			}
		}
	}
	return result
}

func graphDocuments(index candidateIndex, ranked []algorithms.Ranked, relations []graphRelation) []string {
	adjacency := make(map[string][]graphRelation)
	for _, relation := range relations {
		adjacency[relation.From] = append(adjacency[relation.From], relation)
		adjacency[relation.To] = append(adjacency[relation.To], relation)
	}
	scores := make(map[string]float64)
	for rank, item := range ranked {
		row := index.rows[item.Index]
		weight := 1 / float64(rank+1)
		scores[row.documentID] += weight
		for _, slug := range row.seeds {
			neighbors := adjacency[slug]
			for _, edge := range neighbors {
				sources := make(map[string]bool)
				for _, source := range edge.Sources {
					sources[source.DocumentID] = true
				}
				for source := range sources {
					scores[source] += 0.25 * weight / float64(len(neighbors)*len(sources))
				}
			}
		}
	}
	ids := make([]string, 0, len(scores))
	for id := range scores {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool {
		if scores[ids[i]] == scores[ids[j]] {
			return ids[i] < ids[j]
		}
		return scores[ids[i]] > scores[ids[j]]
	})
	return ids
}

func combineCandidates(tree, graph []string) ([]string, int) {
	seen := make(map[string]bool)
	first := tree[:min(15, len(tree))]
	ids := append([]string{}, first...)
	for _, id := range first {
		seen[id] = true
	}
	added := 0
	for _, id := range graph {
		if added == 5 || len(ids) == 20 {
			break
		}
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
			added++
		}
	}
	for _, id := range tree {
		if len(ids) == 20 {
			break
		}
		if !seen[id] {
			ids = append(ids, id)
			seen[id] = true
		}
	}
	return ids, added
}

func rerankDocuments(ctx context.Context, model algorithms.Model, query string, ids []string, documents map[string]document, evidence map[string][]string) ([]hit, error) {
	texts := make([]string, len(ids))
	for i, id := range ids {
		doc, exists := documents[id]
		if !exists {
			return nil, fmt.Errorf("unknown graph source: %s", id)
		}
		texts[i] = doc.Text
	}
	scores, err := model.Rerank(ctx, query, texts)
	if err != nil {
		return nil, err
	}
	if len(scores) != len(ids) {
		return nil, fmt.Errorf("incomplete document reranking")
	}
	items := make([]hit, len(ids))
	for i, id := range ids {
		doc := documents[id]
		proof := evidence[id]
		text := strings.Join(proof, "\n")
		fallback := len(proof) == 0
		if fallback {
			text = doc.Text
		}
		items[i] = hit{DocumentID: id, DocumentName: doc.Name, SourceID: doc.SourceID, Score: float64(scores[i]), Context: text, RawFallback: fallback}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Score > items[j].Score })
	return items[:min(5, len(items))], nil
}

func baselineQuery(ctx context.Context, client *http.Client, fixture corpus, query string, documents map[string]document, token string) ([]hit, error) {
	body, err := json.Marshal(map[string]any{"query": query, "dataset_ids": []string{fixture.LibraryID}, "top_k": 5})
	if err != nil {
		return nil, err
	}
	endpoint := fixture.Base + "/api/v1/knowledge-workspace/teams/" + fixture.TeamID + "/query"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var envelope struct {
		Code    int
		Message string
		Data    struct {
			Results []struct {
				DocumentID   string `json:"document_id"`
				DocumentName string `json:"document_name"`
				Snippet      string
				Score        float64
			}
		}
	}
	if err = json.NewDecoder(resp.Body).Decode(&envelope); err != nil {
		return nil, err
	}
	if resp.StatusCode != 200 || envelope.Code != 0 {
		return nil, fmt.Errorf("baseline Query HTTP %d: %s", resp.StatusCode, envelope.Message)
	}
	var hits []hit
	for _, item := range envelope.Data.Results {
		doc, exists := documents[item.DocumentID]
		if !exists {
			return nil, fmt.Errorf("baseline returned an unknown document")
		}
		hits = append(hits, hit{DocumentID: item.DocumentID, DocumentName: item.DocumentName, SourceID: doc.SourceID, Context: item.Snippet, Score: item.Score})
	}
	return hits, nil
}

// TestCompilationRecallBenchmark is an explicit, read-only, model-backed experiment.
// It deliberately keeps every tested retrieval strategy outside the production API.
func TestCompilationRecallBenchmark(t *testing.T) {
	fixturePath, outputPath, token := os.Getenv("KBASE_BENCH_FIXTURE"), os.Getenv("KBASE_BENCH_OUTPUT"), os.Getenv("KBASE_BENCH_TOKEN")
	if fixturePath == "" || outputPath == "" || token == "" {
		t.Skip("real compilation fixture, result path and library token required")
	}
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture corpus
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	tree, graph, err := buildIndexes(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.rows) == 0 || len(graph.rows) == 0 {
		t.Fatal("both compiled indexes must be nonempty")
	}
	model, err := algorithms.NewModelClient()
	if err != nil {
		t.Fatal(err)
	}
	file, err := os.OpenFile(outputPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	enc := json.NewEncoder(file)
	documents := make(map[string]document)
	for _, doc := range fixture.Documents {
		documents[doc.ID] = doc
	}
	ctx := context.Background()
	client := &http.Client{Timeout: 180 * time.Second}
	for _, q := range fixture.Cases {
		started := time.Now()
		baseline, err := baselineQuery(ctx, client, fixture, q.Query, documents, token)
		if err != nil {
			t.Fatalf("%s baseline: %v", q.ID, err)
		}
		baselineSeconds := time.Since(started).Seconds()
		started = time.Now()
		facts, err := algorithms.Rank(ctx, model, q.Query, tree.vectors, tree.texts, 50)
		if err != nil {
			t.Fatalf("%s fact search: %v", q.ID, err)
		}
		treeIDs := uniqueDocuments(tree, facts)
		evidence := evidenceByDocument(tree, facts)
		treeSeconds := time.Since(started).Seconds()
		started = time.Now()
		treeCandidates := treeIDs[:min(20, len(treeIDs))]
		treeHits, err := rerankDocuments(ctx, model, q.Query, treeCandidates, documents, evidence)
		if err != nil {
			t.Fatalf("%s tree rerank: %v", q.ID, err)
		}
		treeTotal := treeSeconds + time.Since(started).Seconds()
		started = time.Now()
		graphRanks, err := algorithms.Rank(ctx, model, q.Query, graph.vectors, graph.texts, 8)
		if err != nil {
			t.Fatalf("%s graph search: %v", q.ID, err)
		}
		graphIDs := graphDocuments(graph, graphRanks, fixture.Graph.Relations)
		combined, added := combineCandidates(treeIDs, graphIDs)
		hybridHits, err := rerankDocuments(ctx, model, q.Query, combined, documents, evidence)
		if err != nil {
			t.Fatalf("%s hybrid rerank: %v", q.ID, err)
		}
		hybridTotal := treeSeconds + time.Since(started).Seconds()
		row := struct {
			Question question `json:"question"`
			Results  []result `json:"results"`
		}{q, []result{
			{Strategy: "raw", Seconds: baselineSeconds, Hits: baseline},
			{Strategy: "tree", Seconds: treeTotal, Hits: treeHits, CandidateDocs: len(treeCandidates)},
			{Strategy: "tree_graph", Seconds: hybridTotal, Hits: hybridHits, CandidateDocs: len(combined), GraphAdded: added},
		}}
		if err = enc.Encode(row); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s baseline %.2fs tree %.2fs graph %.2fs", q.ID, baselineSeconds, treeTotal, hybridTotal)
	}
}
