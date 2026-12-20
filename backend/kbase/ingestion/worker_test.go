package ingestion

import (
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestChunkBoundaries(t *testing.T) {
	text := strings.Repeat("文", 250) + "。" + strings.Repeat("字", 300)
	chunks := makeChunks(text)
	if len(chunks) != 2 || utf8.RuneCountInString(chunks[0].Content) != 251 {
		t.Fatalf("chunks lengths: %d %d", len(chunks), utf8.RuneCountInString(chunks[0].Content))
	}
	first, second := []rune(chunks[0].Content), []rune(chunks[1].Content)
	if string(first[len(first)-60:]) != string(second[:60]) {
		t.Fatal("overlap changed")
	}
}
func TestCSVAndTSV(t *testing.T) {
	for _, tc := range []struct{ name, data string }{{"test.csv", "型号,电压\nR200,24V\n"}, {"test.tsv", "型号\t电压\nR200\t24V\n"}} {
		got, err := textChunks(tc.name, []byte(tc.data))
		if err != nil {
			t.Fatal(err)
		}
		want := []Chunk{{Content: "型号 | 电压\nR200 | 24V", Positions: [][]float64{}, ImageRefs: []map[string]any{}}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("%s: %+v", tc.name, got)
		}
	}
}
func TestEmptyAndUnsupported(t *testing.T) {
	if _, err := textChunks("empty.txt", []byte(" ")); err == nil {
		t.Fatal("accepted empty content")
	}
	if _, err := textChunks("sample.pdf", []byte("invalid")); err == nil {
		t.Fatal("accepted unsupported parser")
	}
}
