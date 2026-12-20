// Package chat supplies the independent OpenAI-compatible model contract.
package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	compiler "ragflow/internal/ingestion/component/knowledge_compiler/common"
)

type Client struct {
	Base, Model, key string
	http             *http.Client
	maxTokens        int
	reasoningEffort  string
}

func FromEnv() *Client {
	maxTokens, err := strconv.Atoi(os.Getenv("WORKSPACE_CHAT_MAX_TOKENS"))
	if err != nil || maxTokens <= 0 {
		maxTokens = 2048
	}
	return &Client{
		Base:  strings.TrimRight(os.Getenv("WORKSPACE_CHAT_URL"), "/"),
		Model: os.Getenv("WORKSPACE_CHAT_MODEL"), key: os.Getenv("WORKSPACE_CHAT_API_KEY"),
		http: &http.Client{Timeout: 180 * time.Second}, maxTokens: maxTokens,
		reasoningEffort: strings.TrimSpace(os.Getenv("WORKSPACE_CHAT_REASONING_EFFORT")),
	}
}
func (c *Client) Configured() bool { return c.Base != "" && c.Model != "" }
func (c *Client) Generate(ctx context.Context, messages []map[string]any) (string, error) {
	return c.invoke(ctx, messages, false)
}
func (c *Client) invoke(ctx context.Context, messages []map[string]any, jsonMode bool) (string, error) {
	if !c.Configured() {
		return "", fmt.Errorf("未配置独立对话模型")
	}
	payload := map[string]any{"model": c.Model, "messages": messages, "temperature": 0.1, "max_tokens": c.maxTokens}
	if c.reasoningEffort != "" {
		payload["reasoning_effort"] = c.reasoningEffort
	}
	if jsonMode {
		payload["response_format"] = map[string]string{"type": "json_object"}
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.Base+"/chat/completions", bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.key != "" {
		req.Header.Set("Authorization", "Bearer "+c.key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return "", fmt.Errorf("对话模型连接失败: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("对话模型返回状态 %d", resp.StatusCode)
	}
	var body struct {
		Choices []struct{ Message struct{ Content string } }
	}
	if err = json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return "", err
	}
	if len(body.Choices) == 0 || strings.TrimSpace(body.Choices[0].Message.Content) == "" {
		return "", fmt.Errorf("对话模型返回空内容")
	}
	return body.Choices[0].Message.Content, nil
}
func (c *Client) Chat(ctx context.Context, r compiler.ChatRequest) (*compiler.ChatResponse, error) {
	value, err := c.invoke(ctx, []map[string]any{{"role": "system", "content": r.SystemPrompt}, {"role": "user", "content": r.UserPrompt}}, r.JSONMode)
	if err != nil {
		return nil, err
	}
	return &compiler.ChatResponse{Content: value}, nil
}
