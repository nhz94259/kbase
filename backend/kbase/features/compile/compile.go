// Package compile invokes RAGFlow's existing knowledge-compiler variants over
// the authorized published KBase chunks.
package compile

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"

	"github.com/jackc/pgx/v5"
	"gopkg.in/yaml.v3"
	"ragflow/backend/kbase/algorithms"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/features/chat"
	common "ragflow/internal/ingestion/component/knowledge_compiler/common"
	"ragflow/internal/ingestion/component/knowledge_compiler/mindmap"
	"ragflow/internal/ingestion/component/knowledge_compiler/structure"
	"ragflow/internal/ingestion/component/knowledge_compiler/tree"
	"ragflow/internal/ingestion/component/knowledge_compiler/wiki"
	"ragflow/internal/tokenizer"
)

type Service struct {
	App         *core.App
	Chat        *chat.Client
	Models      *algorithms.ModelClient
	TemplateDir string
}
type embedder struct {
	models    *algorithms.ModelClient
	dimension int
}

func (e embedder) Encode(ctx context.Context, texts []string) ([][]float32, error) {
	return e.models.Embed(ctx, texts)
}
func (e embedder) Dimensions() int { return e.dimension }

type tokenCounter struct{}

func (tokenCounter) NumTokens(text string) int { return tokenizer.NumTokensFromString(text) }

var templates = map[string]string{"graph": "knowledge_graph", "mindmap": "mind_map", "tree": "tree", "wiki": "wiki", "page_index": "page_index", "memory_facts": "memory_facts"}

func (s *Service) Run(ctx context.Context, team, library, document, kind string, chunks []common.Chunk, dimension int) (common.Outputs, error) {
	name, ok := templates[kind]
	if !ok {
		return common.Outputs{}, core.Fail(422, "知识编译类型无效")
	}
	if !s.Chat.Configured() {
		return common.Outputs{}, core.Fail(503, "请配置独立对话模型")
	}
	dir := s.TemplateDir
	if dir == "" {
		dir = "internal/ingestion/knowledge_compile/templates"
	}
	raw, err := os.ReadFile(filepath.Join(dir, name+".yaml"))
	if err != nil {
		return common.Outputs{}, err
	}
	var template struct {
		Kind   string
		Config map[string]any
	}
	if err = yaml.Unmarshal(raw, &template); err != nil {
		return common.Outputs{}, err
	}
	variant, err := common.KindToVariant(template.Kind)
	if err != nil {
		return common.Outputs{}, err
	}
	p := common.Param{}.Defaults()
	p.LLMID = s.Chat.Model
	p.EmbeddingModel = s.Models.EmbeddingModel
	p.Language = "Chinese"
	p.Variant = variant
	p.TemplateID = name
	p.TemplateConfig = template.Config
	p.MaxWorkers = 1
	deps := common.Deps{Chat: s.Chat, Embed: embedder{s.Models, dimension}, Tokenizer: tokenCounter{}, TenantID: team, DatasetID: library, ModelContextLen: 8192, ModelMaxOutput: 2048}
	inputs := common.Inputs{Chunks: chunks, DocID: document, LLMID: s.Chat.Model, EmbeddingModel: s.Models.EmbeddingModel, VariantSpecific: map[string]any{"parser_config": template.Config}}
	switch variant {
	case common.VariantStructure:
		return structure.Run(ctx, deps, p, inputs)
	case common.VariantMindmap:
		return mindmap.Run(ctx, deps, p, inputs)
	case common.VariantTree:
		return tree.Run(ctx, deps, p, inputs)
	case common.VariantWiki:
		return wiki.Run(ctx, deps, p, inputs)
	}
	return common.Outputs{}, fmt.Errorf("unsupported compiler variant")
}

const route = "/api/v1/knowledge-workspace/teams/{team_id}/libraries/{library_id}/compilation"

func (s *Service) Register(mux *http.ServeMux) {
	s.App.Handle(mux, "POST "+route, s.run)
	s.App.Handle(mux, "GET "+route, s.list)
	s.App.Handle(mux, "GET "+route+"/library", s.libraryOverview)
}
func (s *Service) run(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	var body struct {
		DocumentID string `json:"document_id"`
		Kind       string
	}
	if err = core.Decode(r, &body); err != nil {
		return nil, err
	}
	if body.Kind == "memory_facts" {
		return nil, core.Fail(422, "请使用 Memory 接口")
	}
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	var revision int
	chunks := []common.Chunk{}
	var dim int
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin", "normal"); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT published_revision FROM documents WHERE id=$1 AND library_id=$2", body.DocumentID, library)
		if err != nil {
			return err
		}
		if row == nil || row["published_revision"] == nil {
			return core.Fail(409, "文档尚未发布索引")
		}
		revision = int(row["published_revision"].(int32))
		rows, err := core.Rows(ctx, tx, "SELECT id,content,embedding,embedding_dim,embedding_model FROM chunks WHERE document_id=$1 ORDER BY ordinal", body.DocumentID)
		if err != nil {
			return err
		}
		for _, row := range rows {
			if row["embedding_model"] != s.Models.EmbeddingModel {
				return core.Fail(409, "请先重新向量化文档")
			}
			data := row["embedding"].([]byte)
			dim = int(row["embedding_dim"].(int32))
			if len(data) != dim*4 {
				return core.Fail(409, "向量维度不正确")
			}
			vector := make([]float32, dim)
			for i := range vector {
				vector[i] = math.Float32frombits(binary.LittleEndian.Uint32(data[i*4:]))
			}
			chunks = append(chunks, common.Chunk{ID: row["id"].(string), Text: row["content"].(string), Content: row["content"].(string), Vector: vector})
		}
		if len(chunks) == 0 {
			return core.Fail(409, "文档没有可编译内容")
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	output, err := s.Run(ctx, team, library, body.DocumentID, body.Kind, chunks, dim)
	if err != nil {
		return nil, core.Fail(503, err.Error())
	}
	if len(output.Products) == 0 {
		return nil, core.Fail(409, "知识编译未生成有效产物")
	}
	payload, err := json.Marshal(output)
	if err != nil {
		return nil, err
	}
	id, created := core.ID(), core.Now()
	err = r.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library, "owner", "admin", "normal"); err != nil {
			return err
		}
		row, err := core.One(ctx, tx, "SELECT published_revision FROM documents WHERE id=$1 AND library_id=$2", body.DocumentID, library)
		if err != nil {
			return err
		}
		if row == nil || row["published_revision"] == nil || int(row["published_revision"].(int32)) != revision {
			return core.Fail(409, "文档已更新，请重新编译")
		}
		_, err = tx.Exec(ctx, "INSERT INTO kbase_go_artifacts(id,team_id,library_id,document_id,revision,kind,owner_id,payload,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", id, team, library, body.DocumentID, revision, body.Kind, u.ID, string(payload), created)
		return err
	})
	return core.Row{"id": id, "kind": body.Kind, "created_at": created, "output": output}, err
}
func (s *Service) list(r *core.Request) (any, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	items := []core.Row{}
	err = r.App.Tx(ctx, false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, u.ID, team, library); err != nil {
			return err
		}
		rows, err := core.Rows(ctx, tx, `SELECT a.id,a.kind,a.document_id,a.revision,a.payload,a.created_at FROM kbase_go_artifacts a JOIN documents d ON d.id=a.document_id WHERE a.team_id=$1 AND a.library_id=$2 AND a.revision=d.published_revision AND ($3='' OR a.document_id=$3) ORDER BY a.created_at DESC,a.id DESC LIMIT 100`, team, library, r.URL.Query().Get("document_id"))
		if err != nil {
			return err
		}
		for _, row := range rows {
			row["output"] = json.RawMessage(row["payload"].(string))
			delete(row, "payload")
			items = append(items, row)
		}
		return nil
	})
	return items, err
}
