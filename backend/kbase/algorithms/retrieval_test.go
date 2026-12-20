package algorithms

import (
	"context"
	"reflect"
	"testing"
)

func TestTokensAndStableCandidates(t *testing.T) {
	want := []string{"退", "款", "退款", "r200", "24v"}
	if got := lexicalTokens("退款 R200 24V"); !reflect.DeepEqual(got, want) {
		t.Fatalf("tokens=%v want %v", got, want)
	}
	texts := []string{"退款到账", "物流签收", "退款到账"}
	got := bm25("退款", texts)
	if got[0] <= 0 || got[1] != 0 || got[0] != got[2] {
		t.Fatalf("unexpected lexical scores %v", got)
	}
	order := candidates([]float32{0.7, 0.9, 0.9}, 3, false)
	if !reflect.DeepEqual(order, []int{1, 2, 0}) {
		t.Fatalf("unstable candidates %v", order)
	}
	if got := fuse([]int{1, 0}, []int{0, 1}); !reflect.DeepEqual(got, []int{0, 1}) {
		t.Fatalf("unexpected RRF tie order %v", got)
	}
}

type testModel struct{}

func (testModel) EmbedQuery(context.Context, string) ([]float32, error) { return []float32{1, 0}, nil }
func (testModel) Rerank(_ context.Context, _ string, passages []string) ([]float32, error) {
	out := make([]float32, len(passages))
	for i := range out {
		out[i] = 0.5
	}
	return out, nil
}

func TestRankPreservesTieOrderAndLimit(t *testing.T) {
	got, err := Rank(context.Background(), testModel{}, "退款", [][]float32{{1, 0}, {0, 1}, {1, 0}}, []string{"退款", "物流", "退款"}, 2)
	if err != nil || len(got) != 2 || got[0].Index != 0 || got[1].Index != 2 {
		t.Fatalf("rank=%+v, err=%v", got, err)
	}
}

func TestRankRejectsInvalidDimension(t *testing.T) {
	_, err := Rank(context.Background(), testModel{}, "退款", [][]float32{{1}}, []string{"退款"}, 1)
	if err == nil {
		t.Fatal("dimension mismatch accepted")
	}
}
