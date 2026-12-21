// Package algorithms implements the existing KBase query ranking contract.
package algorithms

import (
	"context"
	"errors"
	"math"
	"regexp"
	"sort"

	"golang.org/x/text/cases"
)

const CandidateLimit = 50

var tokenPattern = regexp.MustCompile(`[\x{3400}-\x{9fff}]+|[a-z0-9]+`)

func lexicalTokens(text string) []string {
	var tokens []string
	for _, word := range tokenPattern.FindAllString(cases.Fold().String(text), -1) {
		runes := []rune(word)
		if runes[0] >= 0x3400 && runes[0] <= 0x9fff {
			for _, ch := range runes {
				tokens = append(tokens, string(ch))
			}
			for i := 0; i+1 < len(runes); i++ {
				tokens = append(tokens, string(runes[i:i+2]))
			}
		} else {
			tokens = append(tokens, word)
		}
	}
	return tokens
}

func frequencies(tokens []string) map[string]int {
	result := make(map[string]int)
	for _, token := range tokens {
		result[token]++
	}
	return result
}

func bm25(query string, texts []string) []float32 {
	scores := make([]float32, len(texts))
	if len(texts) == 0 {
		return scores
	}
	counts := make([]map[string]int, len(texts))
	lengths := make([]int, len(texts))
	totalLength := 0
	for i, text := range texts {
		tokens := lexicalTokens(text)
		counts[i] = frequencies(tokens)
		lengths[i] = len(tokens)
		totalLength += len(tokens)
	}
	avg := float64(totalLength) / float64(len(texts))
	if avg == 0 {
		avg = 1
	}
	tokens := lexicalTokens(query)
	queryCounts := frequencies(tokens)
	seen := make(map[string]bool)
	for _, term := range tokens {
		if seen[term] {
			continue
		}
		seen[term] = true
		documentFrequency := 0
		for _, count := range counts {
			if count[term] > 0 {
				documentFrequency++
			}
		}
		if documentFrequency == 0 {
			continue
		}
		idf := math.Log1p((float64(len(texts)-documentFrequency) + 0.5) / (float64(documentFrequency) + 0.5))
		for i, count := range counts {
			tf := float64(count[term])
			if tf != 0 {
				saturation := tf + 1.5*(0.25+0.75*float64(lengths[i])/avg)
				scores[i] = float32(float64(scores[i]) + float64(queryCounts[term])*idf*tf*2.5/saturation)
			}
		}
	}
	return scores
}

func candidates(scores []float32, limit int, positiveOnly bool) []int {
	indexes := make([]int, 0, len(scores))
	for i, value := range scores {
		if !positiveOnly || value > 0 {
			indexes = append(indexes, i)
		}
	}
	sort.SliceStable(indexes, func(i, j int) bool { return scores[indexes[i]] > scores[indexes[j]] })
	return indexes[:min(limit, len(indexes))]
}

func fuse(rankings ...[]int) []int {
	fused := make(map[int]float64)
	for _, ranking := range rankings {
		for i, index := range ranking {
			fused[index] += 1.0 / float64(61+i)
		}
	}
	indexes := make([]int, 0, len(fused))
	for index := range fused {
		indexes = append(indexes, index)
	}
	sort.Slice(indexes, func(i, j int) bool {
		a, b := indexes[i], indexes[j]
		if fused[a] == fused[b] {
			return a < b
		}
		return fused[a] > fused[b]
	})
	return indexes[:min(CandidateLimit, len(indexes))]
}

type Model interface {
	EmbedQuery(context.Context, string) ([]float32, error)
	Rerank(context.Context, string, []string) ([]float32, error)
}

type Ranked struct {
	Index int
	Score float32
}

func finite(x float32) bool {
	return !math.IsNaN(float64(x)) && !math.IsInf(float64(x), 0)
}

// QueryVector obtains the same finite query representation for both database
// and in-memory ranking callers.
func QueryVector(ctx context.Context, model Model, query string) ([]float32, error) {
	vector, err := model.EmbedQuery(ctx, query)
	if err != nil {
		return nil, err
	}
	if len(vector) == 0 {
		return nil, errors.New("empty query vector")
	}
	for _, value := range vector {
		if !finite(value) {
			return nil, errors.New("invalid query vector")
		}
	}
	return vector, nil
}

// Dot preserves the historical float32 accumulation order.
func Dot(vector, embedding []float32) (float32, error) {
	if len(embedding) != len(vector) {
		return 0, errors.New("index vector dimension mismatch")
	}
	var dot float32
	for j, value := range embedding {
		if !finite(value) {
			return 0, errors.New("invalid index vector")
		}
		dot += value * vector[j]
	}
	return dot, nil
}

// DenseShortlist retains all candidates that could cross the top-k boundary
// under the supplied conservative floating-point error bounds.
func DenseShortlist(scores, bounds []float64) []int {
	if len(scores) <= CandidateLimit {
		indexes := make([]int, len(scores))
		for i := range indexes {
			indexes[i] = i
		}
		return indexes
	}
	lower := make([]float64, len(scores))
	for i := range scores {
		lower[i] = scores[i] - bounds[i]
	}
	sort.Float64s(lower)
	cutoff := lower[len(lower)-CandidateLimit]
	indexes := make([]int, 0, CandidateLimit)
	for i, score := range scores {
		if score+bounds[i] >= cutoff {
			indexes = append(indexes, i)
		}
	}
	return indexes
}

// Rank takes passages in the original database order and preserves stable ties.
func Rank(ctx context.Context, model Model, query string, embeddings [][]float32, texts []string, topK int) ([]Ranked, error) {
	if len(embeddings) != len(texts) || topK < 1 || topK > CandidateLimit {
		return nil, errors.New("invalid passage count or result limit")
	}
	if len(texts) == 0 {
		return []Ranked{}, nil
	}
	vector, err := QueryVector(ctx, model, query)
	if err != nil {
		return nil, err
	}
	dense := make([]float32, len(texts))
	for i, embedding := range embeddings {
		dense[i], err = Dot(vector, embedding)
		if err != nil {
			return nil, err
		}
	}
	return RankDense(ctx, model, query, dense, texts, topK)
}

// HybridCandidates applies the original lexical and dense Top 50 candidate
// selection and RRF. Both score arrays follow the same document order.
func HybridCandidates(query string, dense []float32, texts []string) []int {
	return fuse(candidates(dense, CandidateLimit, false), candidates(bm25(query, texts), CandidateLimit, true))
}

// RankDense applies the unchanged BM25, stable candidate selection, RRF and
// reranker to dense scores aligned with the original corpus order.
func RankDense(ctx context.Context, model Model, query string, dense []float32, texts []string, topK int) ([]Ranked, error) {
	if len(dense) != len(texts) || topK < 1 || topK > CandidateLimit {
		return nil, errors.New("invalid passage count or result limit")
	}
	if len(texts) == 0 {
		return []Ranked{}, nil
	}
	order := HybridCandidates(query, dense, texts)
	passages := make([]string, len(order))
	for i, index := range order {
		passages[i] = texts[index]
	}
	scores, err := model.Rerank(ctx, query, passages)
	if err != nil {
		return nil, err
	}
	if len(scores) != len(order) {
		return nil, errors.New("model returned wrong number of scores")
	}
	ranked := make([]Ranked, len(order))
	for i, index := range order {
		if !finite(scores[i]) {
			return nil, errors.New("model returned invalid score")
		}
		ranked[i] = Ranked{Index: index, Score: scores[i]}
	}
	sort.SliceStable(ranked, func(i, j int) bool { return ranked[i].Score > ranked[j].Score })
	return ranked[:min(topK, len(ranked))], nil
}
