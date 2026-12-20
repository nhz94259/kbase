// Package sources adapts the original RAGFlow connector registry to team libraries.
package sources

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"ragflow/backend/kbase/core"
	"ragflow/backend/kbase/ingestion"
	"ragflow/internal/common"
	upstream "ragflow/internal/syncer/connector"
)

const route = "/api/v1/knowledge-workspace/teams/{team_id}/libraries/{library_id}/sources"
const syncTimeout = 5 * time.Minute

type Service struct {
	App      *core.App
	registry *upstream.Registry
}

func New(app *core.App) *Service {
	registry := upstream.NewRegistry()
	upstream.RegisterBuiltIns(registry)
	return &Service{App: app, registry: registry}
}

type sourceInput struct {
	Name     string         `json:"name"`
	URL      string         `json:"url"`
	Kind     string         `json:"kind"`
	Config   map[string]any `json:"config"`
	Interval int            `json:"interval_seconds"`
}

func (s *Service) Register(mux *http.ServeMux) {
	s.App.Handle(mux, "GET "+route+"/catalog", s.catalog)
	s.App.Handle(mux, "POST "+route+"/test", s.test)
	s.App.Handle(mux, "POST "+route, s.create)
	s.App.Handle(mux, "GET "+route, s.list)
	s.App.Handle(mux, "PATCH "+route+"/{source_id}", s.configure)
	s.App.Handle(mux, "DELETE "+route+"/{source_id}", s.remove)
	s.App.Handle(mux, "POST "+route+"/{source_id}/sync", s.sync)
	s.App.Handle(mux, "GET "+route+"/{source_id}/runs", s.runs)
}

func (s *Service) authorize(r *core.Request) (string, string, string, error) {
	u, err := core.CurrentUser(r)
	if err != nil {
		return "", "", "", err
	}
	team, library := r.PathValue("team_id"), r.PathValue("library_id")
	err = s.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		_, err := core.RequireLibrary(r.Context(), tx, u.ID, team, library, "owner", "admin")
		return err
	})
	return u.ID, team, library, err
}
func (s *Service) catalog(r *core.Request) (any, error) {
	if _, _, _, err := s.authorize(r); err != nil {
		return nil, err
	}
	return s.registry.ConfigSources(), nil
}

func (s *Service) parseInput(r *core.Request) (sourceInput, upstream.Connector, error) {
	var input sourceInput
	if err := core.Decode(r, &input); err != nil {
		return input, nil, err
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Kind = strings.TrimSpace(input.Kind)
	if input.Name == "" || len([]rune(input.Name)) > 100 || input.Interval < 0 || input.Interval > 86400*30 || (input.Interval > 0 && input.Interval < 60) {
		return input, nil, core.Fail(422, "数据源名称或同步间隔无效")
	}
	if input.Config == nil {
		input.Config = map[string]any{}
	}
	if input.Kind == "rss" && input.Config["feed_url"] == nil {
		input.Config["feed_url"] = strings.TrimSpace(input.URL)
	}
	if input.Kind == "rss" {
		feed, _ := input.Config["feed_url"].(string)
		parsed, err := url.Parse(feed)
		if err != nil || parsed.Host == "" || parsed.User != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return input, nil, core.Fail(422, "RSS 地址无效")
		}
		input.URL = feed
	}
	conn, err := s.registry.OpenFromConfig(input.Kind, input.Config)
	if err != nil {
		return input, nil, core.Fail(422, "数据源配置无效，请检查连接参数")
	}
	return input, conn, nil
}
func (s *Service) test(r *core.Request) (any, error) {
	if _, _, _, err := s.authorize(r); err != nil {
		return nil, err
	}
	_, conn, err := s.parseInput(r)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if err = conn.Validate(ctx); err != nil {
		return nil, core.Fail(422, "连接验证失败，请检查地址、凭据和网络")
	}
	return core.Row{"connected": true}, nil
}

func encodeConfig(config map[string]any) (string, error) {
	wrapped, err := common.EncryptConnectorCredentials(map[string]any{"credentials": config})
	if err != nil {
		return "", err
	}
	if !common.HasEncryptedConnectorCredentials(wrapped) {
		return "", core.Fail(503, "数据源加密密钥尚未配置")
	}
	raw, err := json.Marshal(wrapped)
	return string(raw), err
}
func decodeConfig(source core.Row) (map[string]any, error) {
	if source["config"] == "" {
		return map[string]any{"feed_url": source["url"], "batch_size": 32}, nil
	}
	var wrapped map[string]any
	if err := json.Unmarshal([]byte(source["config"].(string)), &wrapped); err != nil {
		return nil, err
	}
	decoded, err := common.DecryptConnectorCredentials(wrapped)
	if err != nil {
		return nil, err
	}
	config, ok := decoded["credentials"].(map[string]any)
	if !ok {
		return nil, errors.New("invalid source configuration")
	}
	return config, nil
}

func (s *Service) create(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	input, _, err := s.parseInput(r)
	if err != nil {
		return nil, err
	}
	encoded, err := encodeConfig(input.Config)
	if err != nil {
		return nil, err
	}
	// Keep existing RSS uniqueness; other connectors identify their full config.
	raw, err := json.Marshal(input.Config)
	if err != nil {
		return nil, err
	}
	identity := input.Kind + ":" + core.Hash(string(raw))

	id, created := core.ID(), core.Now()
	err = s.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(r.Context(), tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		row, err := core.One(r.Context(), tx, "SELECT id FROM kbase_go_sources WHERE library_id=$1 AND (url=$2 OR ($3='rss' AND url=$4))", library, identity, input.Kind, input.URL)
		if err != nil {
			return err
		}
		if row != nil {
			return core.Fail(409, "此数据源已存在")
		}
		_, err = tx.Exec(r.Context(), `INSERT INTO kbase_go_sources(id,team_id,library_id,name,url,kind,owner_id,created_at,config,interval_seconds,next_sync) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, id, team, library, input.Name, identity, input.Kind, user, created, encoded, input.Interval, ingestion.Epoch()+float64(input.Interval))
		return err
	})
	return core.Row{"id": id, "name": input.Name, "kind": input.Kind, "created_at": created, "interval_seconds": input.Interval}, err
}

func (s *Service) list(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	var rows []core.Row
	err = s.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(r.Context(), tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		var err error
		rows, err = core.Rows(r.Context(), tx, `SELECT s.id,s.name,s.kind,s.created_at,s.last_sync,s.interval_seconds,s.next_sync,
		 (s.lease_until>$3) AS running,(SELECT status FROM kbase_go_source_runs WHERE source_id=s.id ORDER BY started_at DESC,id DESC LIMIT 1) AS last_status
		 FROM kbase_go_sources s WHERE s.team_id=$1 AND s.library_id=$2 ORDER BY s.created_at DESC`, team, library, ingestion.Epoch())
		return err
	})
	return rows, err
}

func (s *Service) configure(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	var input struct {
		Name     string
		Interval int `json:"interval_seconds"`
	}
	if err = core.Decode(r, &input); err != nil {
		return nil, err
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len([]rune(input.Name)) > 100 || input.Interval < 0 || input.Interval > 86400*30 || (input.Interval > 0 && input.Interval < 60) {
		return nil, core.Fail(422, "数据源名称或同步间隔无效")
	}
	err = s.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(r.Context(), tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		tag, err := tx.Exec(r.Context(), "UPDATE kbase_go_sources SET name=$1,interval_seconds=$2,next_sync=$3,owner_id=$4 WHERE id=$5 AND team_id=$6 AND library_id=$7", input.Name, input.Interval, ingestion.Epoch()+float64(input.Interval), user, r.PathValue("source_id"), team, library)
		if err == nil && tag.RowsAffected() == 0 {
			return core.Fail(404, "数据源不存在")
		}
		return err
	})
	return core.Row{"id": r.PathValue("source_id"), "name": input.Name, "interval_seconds": input.Interval}, err
}
func (s *Service) remove(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	err = s.App.Tx(r.Context(), true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(r.Context(), tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		tag, err := tx.Exec(r.Context(), "DELETE FROM kbase_go_sources WHERE id=$1 AND team_id=$2 AND library_id=$3 AND (lease_until IS NULL OR lease_until<=$4)", r.PathValue("source_id"), team, library, ingestion.Epoch())
		if err == nil && tag.RowsAffected() == 0 {
			return core.Fail(409, "数据源不存在或正在同步")
		}
		return err
	})
	return core.Row{"deleted": err == nil}, err
}
func (s *Service) runs(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	var rows []core.Row
	err = s.App.Tx(r.Context(), false, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(r.Context(), tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		row, err := core.One(r.Context(), tx, "SELECT id FROM kbase_go_sources WHERE id=$1 AND team_id=$2 AND library_id=$3", r.PathValue("source_id"), team, library)
		if err != nil {
			return err
		}
		if row == nil {
			return core.Fail(404, "数据源不存在")
		}
		rows, err = core.Rows(r.Context(), tx, "SELECT id,started_at,finished_at,status,created,updated,unchanged,skipped,message FROM kbase_go_source_runs WHERE source_id=$1 ORDER BY started_at DESC,id DESC LIMIT 100", r.PathValue("source_id"))
		return err
	})
	return rows, err
}

func (s *Service) claim(ctx context.Context, user, team, library, id string) (core.Row, error) {
	var source core.Row
	err := s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		now := ingestion.Epoch()
		var err error
		if id == "" {
			source, err = core.One(ctx, tx, "SELECT * FROM kbase_go_sources WHERE interval_seconds>0 AND next_sync<=$1 AND (lease_until IS NULL OR lease_until<=$1) ORDER BY next_sync,id LIMIT 1", now)
		} else {
			if _, err = core.RequireLibrary(ctx, tx, user, team, library, "owner", "admin"); err != nil {
				return err
			}
			source, err = core.One(ctx, tx, "SELECT * FROM kbase_go_sources WHERE id=$1 AND team_id=$2 AND library_id=$3", id, team, library)
		}
		if err != nil {
			return err
		}
		if source == nil {
			if id != "" {
				return core.Fail(404, "数据源不存在")
			}
			return nil
		}
		if until, ok := source["lease_until"].(float64); ok && until > now {
			return core.Fail(409, "同步正在运行")
		}
		run := core.ID()
		_, err = tx.Exec(ctx, "UPDATE kbase_go_source_runs SET status='failed',finished_at=$1,message='上次执行租约过期' WHERE source_id=$2 AND status='running'", core.Now(), source["id"])
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE kbase_go_sources SET lease_id=$1,lease_until=$2 WHERE id=$3", run, now+syncTimeout.Seconds()+30, source["id"])
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "INSERT INTO kbase_go_source_runs(id,source_id,started_at,status) VALUES($1,$2,$3,'running')", run, source["id"], core.Now())
		source["lease_id"] = run
		if user != "" {
			source["owner_id"] = user
		}
		return err
	})
	return source, err
}

func (s *Service) Start(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			row, err := s.claim(ctx, "", "", "", "")
			if err != nil {
				log.Printf("source scheduler claim: %v", err)
				continue
			}
			if row != nil {
				_, _ = s.execute(ctx, row)
			}
		}
	}()
}
func (s *Service) sync(r *core.Request) (any, error) {
	user, team, library, err := s.authorize(r)
	if err != nil {
		return nil, err
	}
	source, err := s.claim(r.Context(), user, team, library, r.PathValue("source_id"))
	if err != nil {
		return nil, err
	}
	return s.execute(r.Context(), source)
}
func (s *Service) execute(parent context.Context, source core.Row) (core.Row, error) {
	ctx, cancel := context.WithTimeout(parent, syncTimeout)
	defer cancel()
	id, team, library, user, run := source["id"].(string), source["team_id"].(string), source["library_id"].(string), source["owner_id"].(string), source["lease_id"].(string)
	counts := map[string]int{"created": 0, "updated": 0, "unchanged": 0, "skipped": 0}
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		_, err := core.RequireLibrary(ctx, tx, user, team, library, "owner", "admin")
		return err
	})
	if err == nil {
		err = s.importSource(ctx, source, user, team, library, id, run, counts)
	}
	status, message := "completed", ""
	if err != nil {
		status, message = "failed", "同步失败，请检查连接配置、权限、来源文件和网络"
	}
	endCtx, endCancel := context.WithTimeout(context.WithoutCancel(parent), 10*time.Second)
	defer endCancel()
	finishErr := s.App.Tx(endCtx, true, func(tx pgx.Tx) error {
		tag, err := tx.Exec(endCtx, "UPDATE kbase_go_sources SET last_sync=CASE WHEN $1='completed' THEN $2 ELSE last_sync END,next_sync=$3+interval_seconds,lease_id=NULL,lease_until=NULL WHERE id=$4 AND lease_id=$5", status, core.Now(), ingestion.Epoch(), id, run)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return core.Fail(409, "同步租约已失效")
		}
		_, err = tx.Exec(endCtx, "UPDATE kbase_go_source_runs SET finished_at=$1,status=$2,message=$3,created=$4,updated=$5,unchanged=$6,skipped=$7 WHERE id=$8", core.Now(), status, message, counts["created"], counts["updated"], counts["unchanged"], counts["skipped"], run)
		return err
	})
	if finishErr != nil {
		return nil, finishErr
	}
	if err != nil {
		return nil, core.Fail(503, message)
	}
	return core.Row{"created": counts["created"], "updated": counts["updated"], "unchanged": counts["unchanged"], "skipped": counts["skipped"], "run_id": run}, nil
}
func (s *Service) importSource(ctx context.Context, source core.Row, user, team, library, id, run string, counts map[string]int) error {
	config, err := decodeConfig(source)
	if err != nil {
		return err
	}
	conn, err := s.registry.OpenFromConfig(source["kind"].(string), config)
	if err != nil {
		return err
	}
	session, err := conn.OpenSync(ctx, upstream.SyncRequest{ConnectorID: id, KBID: library, FromBeginning: true, WindowEnd: time.Now()})
	if err != nil {
		return err
	}
	defer session.Close()
	for {
		batch, err := session.NextBatch(ctx)
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		for _, doc := range batch.Documents {
			if doc.FetchRef != nil && len(doc.Blob) == 0 {
				if doc.FetchRef.SizeHint > 100<<20 {
					counts["skipped"]++
					continue
				}
				fetcher, ok := session.(upstream.Fetcher)
				if !ok {
					return errors.New("connector cannot fetch document")
				}
				doc.Blob, err = fetcher.Fetch(ctx, *doc.FetchRef)
				if errors.Is(err, upstream.ErrDocumentSkipped) || errors.Is(err, upstream.ErrDocumentIneligible) {
					counts["skipped"]++
					continue
				}
				if err != nil {
					return err
				}
			}
			if len(doc.Blob) == 0 || len(doc.Blob) > 100<<20 || doc.SourceID == "" {
				counts["skipped"]++
				continue
			}
			change, err := s.upsert(ctx, user, team, library, id, run, doc)
			if err != nil {
				return err
			}
			counts[change]++
		}
	}
}
func (s *Service) upsert(ctx context.Context, user, team, library, source, run string, doc upstream.SourceDocument) (string, error) {
	if len(doc.Blob) == 0 || len(doc.Blob) > 100<<20 || doc.SourceID == "" {
		return "", core.Fail(400, "同步文档无效")
	}
	digest := core.Hash(string(doc.Blob))
	docID := core.ID()
	ext := strings.ToLower(doc.Extension)
	if ext == "" {
		ext = strings.ToLower(filepath.Ext(doc.DisplayName))
	}
	if ext == "" {
		ext = ".txt"
	}
	if len(ext) > 12 || strings.ContainsAny(ext, "/\\") {
		ext = ".txt"
	}
	fileName := core.ID() + ext
	mimeType := mime.TypeByExtension(ext)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	path := filepath.Join(s.App.DataDir, "files", fileName)
	keep := false
	defer func() {
		if !keep {
			os.Remove(path)
		}
	}()
	result := "unchanged"
	err := s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := core.RequireLibrary(ctx, tx, user, team, library, "owner", "admin"); err != nil {
			return err
		}
		var owns bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM kbase_go_sources WHERE id=$1 AND team_id=$2 AND library_id=$3 AND lease_id=$4 AND lease_until>$5)", source, team, library, run, ingestion.Epoch()).Scan(&owns); err != nil {
			return err
		}
		if !owns {
			return core.Fail(409, "同步租约已失效")
		}
		row, err := core.One(ctx, tx, `SELECT d.id,d.sha256,d.authored FROM kbase_go_source_documents m JOIN documents d ON d.id=m.document_id JOIN kbase_go_sources s ON s.id=m.source_id WHERE m.source_id=$1 AND m.remote_id=$2 AND s.team_id=$3 AND s.library_id=$4 AND d.library_id=$4`, source, doc.SourceID, team, library)
		if err != nil {
			return err
		}
		if row != nil && row["sha256"] == digest {
			return nil
		}
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, err = f.Write(doc.Blob)
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
		timestamp := core.Now()
		if row == nil {
			nameBase := doc.DisplayName
			if nameBase == "" {
				nameBase = doc.SemanticIdentifier
			}
			nameBase = strings.TrimSuffix(nameBase, filepath.Ext(nameBase))
			title := strings.Map(func(r rune) rune {
				if r < 32 || r == '/' || r == '\\' {
					return '_'
				}
				return r
			}, nameBase)
			runes := []rune(title)
			if len(runes) > 150 {
				title = string(runes[:150])
			}
			name := title + "-" + core.Hash(source + doc.SourceID)[:12] + ext
			_, err = tx.Exec(ctx, `INSERT INTO documents(id,library_id,name,size,mime_type,source_path,sha256,ingestion_status,progress_msg,queued_at,created_at,updated_at,content_updated_at,content_update_source) VALUES($1,$2,$3,$4,$9,$5,$6,'SCHEDULED','等待解析',$7,$8,$8,$8,'source_sync')`, docID, library, name, len(doc.Blob), fileName, digest, ingestion.Epoch(), timestamp, mimeType)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, "INSERT INTO kbase_go_source_documents(source_id,remote_id,document_id) VALUES($1,$2,$3)", source, doc.SourceID, docID)
			if err != nil {
				return err
			}
			result = "created"
		} else {
			docID = row["id"].(string)
			_, err = tx.Exec(ctx, "UPDATE documents SET size=$1,source_path=$2,sha256=$3,revision=revision+1,updated_at=$4,mime_type=$6,content_updated_at=$4,content_updated_by=NULL,content_update_source='source_sync' WHERE id=$5", len(doc.Blob), fileName, digest, timestamp, docID, mimeType)
			if err != nil {
				return err
			}
			if err = ingestion.Reset(ctx, tx, docID, true); err != nil {
				return err
			}
			result = "updated"
		}
		_, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", timestamp, library)
		return err
	})
	keep = err == nil && result != "unchanged"
	return result, err
}
