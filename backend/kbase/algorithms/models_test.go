package algorithms

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestModelFailureClassification(t *testing.T) {
	for _, tc := range []struct {
		status    int
		retryable bool
		wantRetry bool
	}{
		{400, false, false},
		{401, false, false},
		{429, false, true},
		{503, true, true},
		{503, false, false},
		{502, false, true},
	} {
		t.Run(fmt.Sprint(tc.status, "-", tc.retryable), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tc.status)
				fmt.Fprintf(w, `{"code":%d,"message":"failure","retryable":%t,"retry_after":3}`, tc.status, tc.retryable)
			}))
			defer server.Close()
			model := ModelClient{EmbeddingURL: server.URL, client: server.Client()}
			_, err := model.Embed(context.Background(), []string{"test"})
			delay, retry := ModelRetry(err)
			if err == nil || retry != tc.wantRetry || (retry && delay != 3) {
				t.Fatalf("err=%v retry=%v delay=%v", err, retry, delay)
			}
		})
	}
}
