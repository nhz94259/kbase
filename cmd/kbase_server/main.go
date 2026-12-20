//
//  Copyright 2026 The InfiniFlow Authors. All Rights Reserved.
//
//  Licensed under the Apache License, Version 2.0 (the "License");
//  you may not use this file except in compliance with the License.
//  You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
//  Unless required by applicable law or agreed to in writing, software
//  distributed under the License is distributed on an "AS IS" BASIS,
//  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
//  See the License for the specific language governing permissions and
//  limitations under the License.
//

// KBase migration entrypoint. It serves the verified Go business routes against
// a v12 PostgreSQL workspace and calls independently deployed model services.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"ragflow/backend/kbase/access"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/collaboration"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/documents"
	"ragflow/backend/kbase/evaluation"
	"ragflow/backend/kbase/features"
	agentfeature "ragflow/backend/kbase/features/agent"
	"ragflow/backend/kbase/features/chat"
	compilerfeature "ragflow/backend/kbase/features/compile"
	mcpfeature "ragflow/backend/kbase/features/mcp"
	memoryfeature "ragflow/backend/kbase/features/memory"
	sourcesfeature "ragflow/backend/kbase/features/sources"
	"ragflow/backend/kbase/ingestion"
	"ragflow/backend/kbase/search"
)

func main() {
	address := flag.String("listen", "127.0.0.1:9472", "HTTP listen address")
	workers := flag.Int("workers", 0, "Go migration indexing workers (isolated acceptance only)")
	initAdmin := flag.Bool("init-admin", false, "initialize first account from WORKSPACE_ADMIN_*")
	flag.Parse()
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	app, err := core.Open(ctx, os.Getenv("WORKSPACE_DATABASE_URL"), os.Getenv("WORKSPACE_DATA_DIR"))
	if err != nil {
		log.Fatal(err)
	}
	defer app.Pool.Close()
	if *initAdmin {
		if err := access.InitializeAdmin(ctx, app, os.Getenv("WORKSPACE_ADMIN_ACCOUNT"), os.Getenv("WORKSPACE_ADMIN_NICKNAME"), os.Getenv("WORKSPACE_ADMIN_PASSWORD")); err != nil {
			log.Fatal(err)
		}
		return
	}
	if err := features.Initialize(ctx, app); err != nil {
		log.Fatal(err)
	}
	models, err := algorithms.NewModelClient()
	if err != nil {
		log.Fatal(err)
	}
	worker, err := ingestion.NewWorker(app, models)
	if err != nil {
		log.Fatal(err)
	}
	worker.Start(ctx, *workers)
	defer func() { cancel(); worker.Wait() }()
	mux := http.NewServeMux()
	health := func(*core.Request) (any, error) {
		return core.Row{"service": "go-knowledge-workspace", "status": "ready", "role": "app", "migration": true}, nil
	}
	app.Handle(mux, "GET /health", health)
	app.Handle(mux, "GET /api/v1/system/ping", health)
	app.Handle(mux, "GET /api/v1/capabilities", func(*core.Request) (any, error) {
		return core.Row{"desktop": false, "product": "knowledge-workspace", "backend": "go"}, nil
	})
	app.Handle(mux, "GET /api/v1/system/config", func(*core.Request) (any, error) {
		return core.Row{"registerEnabled": false, "emailVerificationEnabled": false}, nil
	})
	app.Handle(mux, "GET /api/v1/system/version", func(*core.Request) (any, error) { return core.Row{"version": "0.1.0-go-migration"}, nil })
	access.RegisterAccounts(app, mux)
	access.RegisterTeams(app, mux)
	access.RegisterTokens(app, mux)
	documentService := &documents.Service{App: app, EmbeddingModel: models.EmbeddingModel}
	documentService.Register(mux)
	(&collaboration.Service{App: app, Documents: documentService}).Register(mux)
	s := &search.Service{App: app, Models: models, EmbeddingModel: models.EmbeddingModel}
	s.Register(mux)
	chatModel := chat.FromEnv()
	compiler := &compilerfeature.Service{App: app, Chat: chatModel, Models: models}
	compiler.Register(mux)
	mem := &memoryfeature.Service{App: app, Models: models, Compiler: compiler}
	mem.Register(mux)
	if os.Getenv("RAGFLOW_CONNECTOR_KEY") == "" {
		key := sha256.Sum256([]byte("kbase-source-config:" + os.Getenv("WORKSPACE_INTERNAL_TOKEN")))
		if err := os.Setenv("RAGFLOW_CONNECTOR_KEY", base64.StdEncoding.EncodeToString(key[:])); err != nil {
			log.Fatal(err)
		}
	}
	sourceService := sourcesfeature.New(app)
	sourceService.Register(mux)
	if *workers > 0 {
		sourceService.Start(ctx)
	}
	(&agentfeature.Service{Search: s, Chat: chatModel, Memory: mem}).Register(mux)
	mcpHandler := mcpfeature.New(s)
	defer mcpHandler.Close()
	mux.Handle("/mcp", mcpHandler)
	mux.Handle("/mcp/", mcpHandler)
	(&evaluation.Service{Search: s}).Register(mux)
	app.Handle(mux, "GET /api/v1/knowledge-workspace/models", func(r *core.Request) (any, error) {
		if _, err := core.CurrentUser(r); err != nil {
			return nil, err
		}
		return models.Info(r.Context())
	})
	dir := os.Getenv("WORKSPACE_UI_DIR")
	if dir == "" {
		dir = "web/dist-workspace"
	}
	if _, err := os.Stat(filepath.Join(dir, "index.html")); err == nil {
		index := func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, filepath.Join(dir, "index.html")) }
		for _, route := range []string{"/", "/login", "/login-next", "/knowledge-workspace"} {
			if route == "/" {
				mux.HandleFunc("GET /{$}", index)
			} else {
				mux.HandleFunc("GET "+route, index)
			}
		}
		mux.Handle("/", http.FileServer(http.Dir(dir)))
	}
	server := &http.Server{Addr: *address, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdown)
	}()
	log.Printf("KBase Go migration service listening on %s", *address)
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
