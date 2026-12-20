// Package mcp adapts RAGFlow's native MCP server to KBase's single-library tokens.
package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/search"
	upstream "ragflow/internal/mcp"
	"ragflow/internal/permission"
)

func New(service *search.Service) *upstream.Handler {
	resolve := func(ctx context.Context, token string) (string, error) {
		if !strings.HasPrefix(token, "kb_") || len(token) != 46 {
			return "", fmt.Errorf("invalid library token")
		}
		hash := core.Hash(token)
		err := service.App.Tx(ctx, false, func(tx pgx.Tx) error { _, err := core.RequireLibraryToken(ctx, tx, hash, "", ""); return err })
		return hash, err
	}
	return upstream.NewHandler(resolve, func() upstream.Connector {
		return &connector{service: service}
	}, upstream.Options{StreamableHTTP: true, JSONResponse: true})
}

type connector struct{ service *search.Service }

func (c *connector) library(ctx context.Context) (core.Row, error) {
	var row core.Row
	err := c.service.App.Tx(ctx, false, func(tx pgx.Tx) error {
		var err error
		row, err = core.RequireLibraryToken(ctx, tx, permission.UserIDFromContext(ctx), "", "")
		return err
	})
	return row, err
}
func (c *connector) ListDatasets(ctx context.Context, page, pageSize int) (string, error) {
	library, err := c.library(ctx)
	if err != nil {
		return "", err
	}
	if page > 1 {
		return "", nil
	}
	data, err := json.Marshal(core.Row{"id": library["id"], "name": library["name"]})
	return string(data), err
}
func (c *connector) ListChats(context.Context, int, int, string, bool) (string, error) {
	return "", fmt.Errorf("知识库 Token 仅授权知识库与检索")
}
func (c *connector) Retrieval(ctx context.Context, req upstream.RetrievalRequest) (*upstream.RetrievalOutput, error) {
	library, err := c.library(ctx)
	if err != nil {
		return nil, err
	}
	if req.SearchAll && len(req.DatasetIDs) > 0 {
		return nil, fmt.Errorf("请选择单一检索范围")
	}
	if !req.SearchAll && (len(req.DatasetIDs) != 1 || req.DatasetIDs[0] != library["id"]) {
		return nil, fmt.Errorf("知识库 Token 无权访问所选知识库")
	}
	if req.RerankID != "" {
		return nil, fmt.Errorf("知识库 Token 不支持覆盖模型")
	}
	page, size := max(1, req.Page), req.PageSize
	if size <= 0 {
		size = 10
	}
	if page > algorithms.CandidateLimit || size > algorithms.CandidateLimit {
		return nil, fmt.Errorf("分页超出检索候选范围")
	}
	q, _, err := search.Validate(search.Query{Query: req.Question})
	if err != nil {
		return nil, err
	}
	metadata, hits, err := c.service.ForToken(ctx, permission.UserIDFromContext(ctx), library["team_id"].(string), library["id"].(string), q, algorithms.CandidateLimit, req.DocumentIDs)
	if err != nil {
		return nil, err
	}
	start := min((page-1)*size, len(hits))
	end := min(start+size, len(hits))
	items := make([]map[string]any, 0, end-start)
	for i, hit := range hits[start:end] {
		if req.MaxChars > 0 && len([]rune(hit.Snippet)) > req.MaxChars {
			hit.Snippet = string([]rune(hit.Snippet)[:req.MaxChars])
		}
		hit.Rank = start + i + 1
		hit.ChunkID = hit.ID
		raw, err := json.Marshal(hit)
		if err != nil {
			return nil, err
		}
		var item map[string]any
		if err = json.Unmarshal(raw, &item); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return &upstream.RetrievalOutput{
		Source: map[string]any{"dataset_id": metadata["id"], "dataset_name": metadata["name"], "team_id": metadata["team_id"]},
		Chunks: items, Pagination: map[string]any{"page": page, "page_size": size, "total": len(hits), "truncated": end < len(hits)},
		QueryInfo: map[string]any{"question": q, "dataset_ids": []string{library["id"].(string)}},
	}, nil
}
