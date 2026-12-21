// Package core owns the existing KBase data and HTTP contracts.
package core

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"mime"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string              { return e.Message }
func Fail(status int, message string) error { return &Error{status, message} }

type Row = map[string]any

type App struct {
	Pool    *pgxpool.Pool
	DataDir string
}

//go:embed schema.sql
var schemaSQL string

//go:embed schema_v13.sql
var schemaV13SQL string

//go:embed schema_v14.sql
var schemaV14SQL string

//go:embed schema_v15.sql
var schemaV15SQL string

const schemaVersion = 15

func Open(ctx context.Context, url, dataDir string) (*App, error) {
	if url == "" || dataDir == "" {
		return nil, fmt.Errorf("WORKSPACE_DATABASE_URL and WORKSPACE_DATA_DIR are required")
	}
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, err
	}
	app := &App{Pool: pool, DataDir: dataDir}
	err = app.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "CREATE TABLE IF NOT EXISTS workspace_schema_version(version INTEGER NOT NULL)"); err != nil {
			return err
		}
		var version int
		err := tx.QueryRow(ctx, "SELECT version FROM workspace_schema_version").Scan(&version)
		if errors.Is(err, pgx.ErrNoRows) {
			var count int
			if err = tx.QueryRow(ctx, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=current_schema() AND table_name<>'workspace_schema_version'").Scan(&count); err != nil {
				return err
			}
			if count != 0 {
				return fmt.Errorf("refusing to initialize a nonempty database without KBase schema version")
			}
			for _, statement := range strings.Split(schemaSQL, ";") {
				if strings.TrimSpace(statement) == "" {
					continue
				}
				if _, err = tx.Exec(ctx, statement); err != nil {
					return err
				}
			}
			if _, err = tx.Exec(ctx, "INSERT INTO workspace_schema_version(version) VALUES(12)"); err != nil {
				return err
			}
			version = 12
		}
		if err != nil {
			return err
		}
		if version == 12 {
			if _, err = tx.Exec(ctx, schemaV13SQL); err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, "UPDATE workspace_schema_version SET version=13"); err != nil {
				return err
			}
			version = 13
		}
		if version == 13 {
			if _, err = tx.Exec(ctx, schemaV14SQL); err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, "UPDATE workspace_schema_version SET version=14"); err != nil {
				return err
			}
			version = 14
		}
		if version == 14 {
			if _, err = tx.Exec(ctx, schemaV15SQL); err != nil {
				return fmt.Errorf("pgvector workspace migration (install the vector extension on PostgreSQL 16): %w", err)
			}
			if _, err = tx.Exec(ctx, "UPDATE workspace_schema_version SET version=$1", schemaVersion); err != nil {
				return err
			}
			version = schemaVersion
		}
		if version != schemaVersion {
			return fmt.Errorf("expected workspace schema v%d, got %d", schemaVersion, version)
		}
		return nil
	})
	if err != nil {
		pool.Close()
		return nil, err
	}
	return app, nil
}

func (a *App) Tx(ctx context.Context, write bool, fn func(pgx.Tx) error) error {
	options := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	if write {
		options = pgx.TxOptions{}
	}
	tx, err := a.Pool.BeginTx(ctx, options)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if write {
		if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", int64(72930204122601)); err != nil {
			return err
		}
	}
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func Rows(ctx context.Context, tx pgx.Tx, query string, args ...any) ([]Row, error) {
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	result, err := pgx.CollectRows(rows, pgx.RowToMap)
	if result == nil {
		result = []Row{}
	}
	return result, err
}
func One(ctx context.Context, tx pgx.Tx, query string, args ...any) (Row, error) {
	rows, err := Rows(ctx, tx, query, args...)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}
func Now() string                 { return time.Now().UTC().Format("2006-01-02T15:04:05+00:00") }
func TimeText(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05+00:00") }
func ID() string {
	var data [16]byte
	if _, err := rand.Read(data[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(data[:])
}
func RandomToken() string {
	var data [32]byte
	if _, err := rand.Read(data[:]); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(data[:])
}
func Hash(value string) string {
	digest := sha256.Sum256([]byte(value))
	return hex.EncodeToString(digest[:])
}

type Request struct {
	Writer http.ResponseWriter
	*http.Request
	App *App
}
type Handler func(*Request) (any, error)

type File struct {
	File       *os.File
	Name       string
	Mime       string
	Attachment bool
}

func (a *App) Handle(mux *http.ServeMux, pattern string, handler Handler) {
	mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		data, err := handler(&Request{Writer: w, Request: r, App: a})
		if file, ok := data.(File); ok && err == nil {
			defer file.File.Close()
			info, statErr := file.File.Stat()
			if statErr == nil {
				w.Header().Set("X-Content-Type-Options", "nosniff")
				w.Header().Set("Cache-Control", "private, no-store")
				if file.Mime != "" {
					w.Header().Set("Content-Type", file.Mime)
				}
				if file.Attachment {
					w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": file.Name}))
				}
				http.ServeContent(w, r, file.Name, info.ModTime(), file.File)
				return
			}
			err = statErr
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		if err != nil {
			var apiErr *Error
			if !errors.As(err, &apiErr) {
				log.Printf("workspace request %s failed: %v", r.URL.Path, err)
				apiErr = &Error{500, "服务请求失败"}
			}
			w.WriteHeader(apiErr.Status)
			_ = json.NewEncoder(w).Encode(map[string]any{"code": apiErr.Status, "data": nil, "message": apiErr.Message})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": data, "message": "成功"})
	})
}

func Decode(r *Request, value any) error {
	reader := http.MaxBytesReader(r.Writer, r.Body, 2<<20)
	decoder := json.NewDecoder(reader)
	if err := decoder.Decode(value); err != nil {
		return Fail(422, "请求参数格式不正确，请检查输入。")
	}
	return nil
}
