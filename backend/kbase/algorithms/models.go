package algorithms

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type RetryableModelError struct {
	Message    string
	RetryAfter float64
}

func (e *RetryableModelError) Error() string { return e.Message }
func ModelRetry(err error) (float64, bool) {
	var retry *RetryableModelError
	if errors.As(err, &retry) {
		return retry.RetryAfter, true
	}
	return 0, false
}

type ModelClient struct {
	EmbeddingURL, RerankURL, EmbeddingModel, RerankModel string
	token                                                string
	client                                               *http.Client
}

func NewModelClient() (*ModelClient, error) {
	embedding := os.Getenv("WORKSPACE_EMBEDDING_MODEL")
	if embedding == "" {
		embedding = "BAAI/bge-small-zh-v1.5"
	}
	if version := strings.TrimSpace(os.Getenv("WORKSPACE_EMBEDDING_INDEX_VERSION")); version != "" {
		embedding += "@" + version
	}
	rerank := os.Getenv("WORKSPACE_RERANK_MODEL")
	if rerank == "" {
		rerank = "BAAI/bge-reranker-base"
	}
	timeout := 300.0
	if value := os.Getenv("WORKSPACE_MODEL_RPC_TIMEOUT"); value != "" {
		var err error
		timeout, err = strconv.ParseFloat(value, 64)
		if err != nil || timeout < 0.1 || math.IsNaN(timeout) || math.IsInf(timeout, 0) {
			return nil, fmt.Errorf("invalid model timeout")
		}
	}
	m := &ModelClient{EmbeddingURL: strings.TrimRight(os.Getenv("WORKSPACE_EMBEDDING_SERVICE_URL"), "/"), RerankURL: strings.TrimRight(os.Getenv("WORKSPACE_RERANK_SERVICE_URL"), "/"), EmbeddingModel: embedding, RerankModel: rerank, token: os.Getenv("WORKSPACE_INTERNAL_TOKEN"), client: &http.Client{Timeout: time.Duration(timeout * float64(time.Second))}}
	if m.EmbeddingURL == "" || m.RerankURL == "" || m.token == "" {
		return nil, fmt.Errorf("independent model service urls and internal token are required")
	}
	return m, nil
}

func (m *ModelClient) call(ctx context.Context, base, action string, payload any, dest any) error {
	method := http.MethodGet
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		method, body = http.MethodPost, bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+"/internal/v1/"+action, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return &RetryableModelError{Message: "模型服务连接失败: " + err.Error()}
	}
	defer resp.Body.Close()
	var envelope struct {
		Code       int
		Message    string
		Data       json.RawMessage
		Retryable  bool
		RetryAfter float64 `json:"retry_after"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&envelope); err != nil {
		return &RetryableModelError{Message: "模型服务返回无效结果: " + err.Error()}
	}
	if resp.StatusCode != 200 || envelope.Code != 0 {
		if envelope.Retryable || resp.StatusCode == 408 || resp.StatusCode == 429 || resp.StatusCode == 502 || resp.StatusCode == 504 {
			return &RetryableModelError{Message: envelope.Message, RetryAfter: max(0, envelope.RetryAfter)}
		}
		return fmt.Errorf("模型服务调用失败: %s", envelope.Message)
	}
	if err := json.Unmarshal(envelope.Data, dest); err != nil {
		return fmt.Errorf("模型服务输出不符合约定: %w", err)
	}
	return nil
}

func (m *ModelClient) EmbedQuery(ctx context.Context, query string) ([]float32, error) {
	var result struct{ Vector []float32 }
	err := m.call(ctx, m.EmbeddingURL, "embed-query", map[string]any{"model": m.EmbeddingModel, "query": query}, &result)
	return result.Vector, err
}
func (m *ModelClient) Embed(ctx context.Context, texts []string) ([][]float32, error) {
	var result struct{ Vectors [][]float32 }
	err := m.call(ctx, m.EmbeddingURL, "embed", map[string]any{"model": m.EmbeddingModel, "texts": texts}, &result)
	return result.Vectors, err
}
func (m *ModelClient) Rerank(ctx context.Context, query string, passages []string) ([]float32, error) {
	var result struct{ Scores []float32 }
	err := m.call(ctx, m.RerankURL, "rerank", map[string]any{"model": m.RerankModel, "query": query, "texts": passages}, &result)
	return result.Scores, err
}

func (m *ModelClient) Info(ctx context.Context) (map[string]any, error) {
	var embedding, rerank map[string]any
	if err := m.call(ctx, m.EmbeddingURL, "info", nil, &embedding); err != nil {
		return nil, err
	}
	if err := m.call(ctx, m.RerankURL, "info", nil, &rerank); err != nil {
		return nil, err
	}
	return map[string]any{"embedding_model": embedding["embedding_model"], "rerank_model": rerank["rerank_model"], "mode": "distributed", "embedding_mode": embedding["embedding_mode"], "rerank_mode": rerank["rerank_mode"], "embedding_loaded": embedding["embedding_loaded"], "rerank_loaded": rerank["rerank_loaded"]}, nil
}
