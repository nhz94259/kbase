package chat

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFromEnvGenerationOptions(t *testing.T) {
	for _, tc := range []struct {
		name, maxTokens, effort string
		wantTokens              float64
	}{
		{name: "defaults", wantTokens: 2048},
		{name: "configured", maxTokens: "8192", effort: "low", wantTokens: 8192},
		{name: "invalid token limit", maxTokens: "-1", wantTokens: 2048},
	} {
		t.Run(tc.name, func(t *testing.T) {
			requests := make(chan map[string]any, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload map[string]any
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				requests <- payload
				_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"ok"}}]}`))
			}))
			defer server.Close()
			t.Setenv("WORKSPACE_CHAT_URL", server.URL)
			t.Setenv("WORKSPACE_CHAT_MODEL", "model")
			t.Setenv("WORKSPACE_CHAT_API_KEY", "")
			t.Setenv("WORKSPACE_CHAT_MAX_TOKENS", tc.maxTokens)
			t.Setenv("WORKSPACE_CHAT_REASONING_EFFORT", tc.effort)
			result, err := FromEnv().Generate(context.Background(), []map[string]any{{"role": "user", "content": "hello"}})
			if err != nil || result != "ok" {
				t.Fatalf("Generate = %q, %v", result, err)
			}
			payload := <-requests
			if payload["max_tokens"] != tc.wantTokens {
				t.Fatalf("max_tokens = %v, want %v", payload["max_tokens"], tc.wantTokens)
			}
			effort, exists := payload["reasoning_effort"]
			if tc.effort == "" && exists || tc.effort != "" && effort != tc.effort {
				t.Fatalf("reasoning_effort = %v (present %v), want %q", effort, exists, tc.effort)
			}
		})
	}
}
