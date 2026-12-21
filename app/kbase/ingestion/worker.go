package ingestion

import (
	"context"
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/unicode"
	"ragflow/app/kbase/algorithms"
	"ragflow/app/kbase/core"
)

type Worker struct {
	App          *core.App
	Models       *algorithms.ModelClient
	wg           sync.WaitGroup
	leaseSeconds float64
	maxRetries   int
	retryBase    float64
	retryMax     float64
	batchSize    int
}

func NewWorker(app *core.App, models *algorithms.ModelClient) (*Worker, error) {
	w := &Worker{App: app, Models: models, leaseSeconds: 60, maxRetries: 3, retryBase: 2, retryMax: 120, batchSize: 24}
	for _, setting := range []struct {
		key     string
		target  *float64
		minimum float64
	}{
		{"WORKSPACE_INDEX_LEASE_SECONDS", &w.leaseSeconds, 0.3},
		{"WORKSPACE_INDEX_RETRY_BASE_SECONDS", &w.retryBase, 0.01},
		{"WORKSPACE_INDEX_RETRY_MAX_SECONDS", &w.retryMax, 0.01},
	} {
		if raw := os.Getenv(setting.key); raw != "" {
			value, err := strconv.ParseFloat(raw, 64)
			if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < setting.minimum {
				return nil, fmt.Errorf("invalid %s", setting.key)
			}
			*setting.target = value
		}
	}
	if raw := os.Getenv("WORKSPACE_INDEX_MAX_RETRIES"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 0 {
			return nil, fmt.Errorf("invalid WORKSPACE_INDEX_MAX_RETRIES")
		}
		w.maxRetries = value
	}
	if w.retryMax < w.retryBase {
		return nil, fmt.Errorf("invalid retry maximum")
	}
	return w, nil
}

type Chunk struct {
	Content   string           `json:"content"`
	Page      *int             `json:"page"`
	Positions [][]float64      `json:"positions"`
	ImageRefs []map[string]any `json:"image_refs"`
}

func makeChunks(text string) []Chunk {
	chars := []rune(text)
	chunks := []Chunk{}
	for start := 0; start < len(chars); {
		end := min(start+420, len(chars))
		if end < len(chars) {
			for i := end - 1; i >= start+210; i-- {
				if strings.ContainsRune("\n。！？；.!?; ", chars[i]) {
					end = i + 1
					break
				}
			}
		}
		if content := strings.TrimSpace(string(chars[start:end])); content != "" {
			chunks = append(chunks, Chunk{Content: content, Positions: [][]float64{}, ImageRefs: []map[string]any{}})
		}
		if end == len(chars) {
			break
		}
		start = end - 60
	}
	return chunks
}
func readText(raw []byte) (string, error) {
	if len(raw) >= 3 && string(raw[:3]) == "\xef\xbb\xbf" {
		raw = raw[3:]
	}
	if !utf8.Valid(raw) {
		var err error
		if len(raw) >= 2 && (string(raw[:2]) == "\xfe\xff" || string(raw[:2]) == "\xff\xfe") {
			raw, err = unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder().Bytes(raw)
		} else {
			raw, err = simplifiedchinese.GB18030.NewDecoder().Bytes(raw)
		}
		if err != nil {
			return "", err
		}
	}
	if strings.ContainsRune(string(raw), 0) {
		return "", fmt.Errorf("文件文本编码不受支持")
	}
	return string(raw), nil
}
func textChunks(name string, raw []byte) ([]Chunk, error) {
	text, err := readText(raw)
	if err != nil {
		return nil, err
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".csv", ".tsv":
		reader := csv.NewReader(strings.NewReader(text))
		reader.FieldsPerRecord = -1
		reader.LazyQuotes = true
		if strings.EqualFold(filepath.Ext(name), ".tsv") {
			reader.Comma = '\t'
		}
		records, err := reader.ReadAll()
		if err != nil {
			return nil, err
		}
		lines := []string{}
		for _, record := range records {
			nonempty := false
			for _, value := range record {
				if value != "" {
					nonempty = true
					break
				}
			}
			if nonempty {
				lines = append(lines, strings.Join(record, " | "))
			}
		}
		text = strings.Join(lines, "\n")
	case ".txt", ".md", ".markdown", ".json":
	default:
		return nil, fmt.Errorf("该格式的 Go 解析器还未通过迁移验收")
	}
	if utf8.RuneCountInString(text) > 5000000 {
		return nil, fmt.Errorf("文档文本超过五百万字符解析限制")
	}
	chunks := makeChunks(text)
	if len(chunks) == 0 {
		return nil, fmt.Errorf("没有提取到可向量化的文本")
	}
	return chunks, nil
}

func (w *Worker) Start(ctx context.Context, count int) {
	if count > 0 {
		if err := w.App.Tx(ctx, true, func(tx pgx.Tx) error {
			model := w.Models.EmbeddingModel
			_, err := tx.Exec(ctx, `UPDATE documents SET ingestion_status='SCHEDULED',progress=0,progress_msg='模型变更，等待重建',queue_priority=-10,queued_at=$1,retry_at=0,retry_count=0,updated_at=$2,index_target_model=$3 WHERE (ingestion_status='COMPLETED' OR (ingestion_status='FAILED' AND COALESCE(index_target_model,'')<>$3)) AND EXISTS(SELECT 1 FROM chunks WHERE document_id=documents.id AND embedding_model<>$3)`, Epoch(), core.Now(), model)
			return err
		}); err != nil {
			log.Printf("index model refresh: %v", err)
		}
	}
	for i := 0; i < count; i++ {
		w.wg.Add(1)
		go func() { defer w.wg.Done(); w.loop(ctx) }()
	}
}
func (w *Worker) Wait() { w.wg.Wait() }
func (w *Worker) loop(ctx context.Context) {
	for ctx.Err() == nil {
		task, err := w.claim(ctx)
		if err == nil && task != nil {
			w.process(ctx, task)
			continue
		}
		if err != nil && ctx.Err() == nil {
			log.Printf("index queue: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
	}
}
func (w *Worker) process(ctx context.Context, t *task) {
	child, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		tick := time.NewTicker(time.Duration(w.leaseSeconds / 4 * float64(time.Second)))
		defer tick.Stop()
		for {
			select {
			case <-child.Done():
				return
			case <-tick.C:
				err := w.App.Tx(child, true, func(tx pgx.Tx) error {
					tag, err := tx.Exec(child, `UPDATE documents SET lease_until=$1 WHERE id=$2 AND revision=$3 AND lease_token=$4 AND ingestion_status='RUNNING' AND lease_until>$5`, Epoch()+w.leaseSeconds, t.ID, t.Revision, t.Lease, Epoch())
					if err != nil {
						return err
					}
					if tag.RowsAffected() != 1 {
						return fmt.Errorf("lease lost")
					}
					return nil
				})
				if err != nil {
					cancel()
					return
				}
			}
		}
	}()
	chunks, err := w.parse(child, t)
	if err == nil {
		err = w.embedAndPublish(child, t, chunks)
	}
	cancel()
	<-done
	if err != nil && ctx.Err() == nil {
		finish, cancelFinish := context.WithTimeout(ctx, 5*time.Second)
		defer cancelFinish()
		_ = w.App.Tx(finish, true, func(tx pgx.Tx) error {
			if err := owns(finish, tx, t); err != nil {
				return err
			}
			retryAfter, retryable := algorithms.ModelRetry(err)
			if chunks != nil && retryable && t.Retries < w.maxRetries {
				_, err := tx.Exec(finish, `UPDATE documents SET ingestion_status='SCHEDULED',retry_count=retry_count+1,retry_at=$1,progress_msg=$2,lease_token=NULL,lease_until=NULL,updated_at=$3 WHERE id=$4`, Epoch()+math.Max(retryAfter, math.Min(w.retryMax, w.retryBase*math.Pow(2, float64(min(t.Retries, 20))))), "向量化暂时失败，等待重试", core.Now(), t.ID)
				return err
			}
			if !retryable {
				if _, cleanErr := tx.Exec(finish, "DELETE FROM embedding_checkpoints WHERE document_id=$1", t.ID); cleanErr != nil {
					return cleanErr
				}
			}
			_, err := tx.Exec(finish, `UPDATE documents SET ingestion_status='FAILED',retry_at=0,progress_msg=$1,lease_token=NULL,lease_until=NULL,updated_at=$2 WHERE id=$3`, "索引失败："+err.Error(), core.Now(), t.ID)
			return err
		})
	}
}
func (w *Worker) parse(ctx context.Context, t *task) ([]Chunk, error) {
	// Resume an already parsed v12 task without invoking the parser again.
	var chunks []Chunk
	err := w.App.Tx(ctx, false, func(tx pgx.Tx) error {
		row, err := core.One(ctx, tx, "SELECT chunks_json,images_json FROM parsed_documents WHERE document_id=$1 AND revision=$2", t.ID, t.Revision)
		if err != nil {
			return err
		}
		if row == nil {
			return nil
		}
		return json.Unmarshal([]byte(row["chunks_json"].(string)), &chunks)
	})
	if err != nil {
		return nil, err
	}
	if len(chunks) > 0 {
		return chunks, nil
	}
	if filepath.Base(t.File) != t.File {
		return nil, fmt.Errorf("文件路径无效")
	}
	raw, err := os.ReadFile(filepath.Join(w.App.DataDir, "files", t.File))
	if err != nil {
		return nil, err
	}
	var records []ImageRecord
	switch strings.ToLower(filepath.Ext(t.Name)) {
	case ".txt", ".md", ".markdown", ".json", ".csv", ".tsv":
		chunks, err = textChunks(t.Name, raw)
	default:
		chunks, records, err = complexChunks(ctx, filepath.Join(w.App.DataDir, "images"), t.Name, raw)
	}
	if err != nil {
		return nil, err
	}
	if records == nil {
		records = []ImageRecord{}
	}
	imagesJSON, err := json.Marshal(records)
	if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(chunks)
	if err != nil {
		return nil, err
	}
	err = w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if err := owns(ctx, tx, t); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO parsed_documents(document_id,revision,chunks_json,images_json) VALUES($1,$2,$3,$4) ON CONFLICT(document_id) DO UPDATE SET revision=EXCLUDED.revision,chunks_json=EXCLUDED.chunks_json,images_json=EXCLUDED.images_json`, t.ID, t.Revision, string(encoded), string(imagesJSON)); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "UPDATE documents SET ingestion_stage='embed',progress=0.35,progress_msg='正在向量化' WHERE id=$1", t.ID)
		return err
	})
	return chunks, err
}
func vectorBytes(v []float32) ([]byte, error) {
	if len(v) == 0 {
		return nil, fmt.Errorf("empty vector")
	}
	data := make([]byte, len(v)*4)
	var norm float64
	for i, value := range v {
		if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) {
			return nil, fmt.Errorf("invalid vector")
		}
		norm += float64(value) * float64(value)
		binary.LittleEndian.PutUint32(data[i*4:], math.Float32bits(value))
	}
	if norm == 0 || math.IsNaN(norm) || math.IsInf(norm, 0) {
		return nil, fmt.Errorf("invalid vector norm")
	}
	return data, nil
}
func (w *Worker) embedAndPublish(ctx context.Context, t *task, chunks []Chunk) error {
	model := w.Models.EmbeddingModel
	for offset := 0; offset < len(chunks); offset += w.batchSize {
		end := min(offset+w.batchSize, len(chunks))
		indices := []int{}
		texts := []string{}
		err := w.App.Tx(ctx, false, func(tx pgx.Tx) error {
			for i := offset; i < end; i++ {
				row, err := core.One(ctx, tx, "SELECT content_hash FROM embedding_checkpoints WHERE document_id=$1 AND revision=$2 AND model=$3 AND ordinal=$4", t.ID, t.Revision, model, i)
				if err != nil {
					return err
				}
				if row == nil || row["content_hash"] != core.Hash(chunks[i].Content) {
					indices = append(indices, i)
					texts = append(texts, chunks[i].Content)
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		if len(texts) == 0 {
			continue
		}
		vectors, err := w.Models.Embed(ctx, texts)
		if err != nil {
			return err
		}
		if len(vectors) != len(indices) {
			return fmt.Errorf("invalid vector count")
		}
		err = w.App.Tx(ctx, true, func(tx pgx.Tx) error {
			if err := owns(ctx, tx, t); err != nil {
				return err
			}
			for j, i := range indices {
				raw, err := vectorBytes(vectors[j])
				if err != nil {
					return err
				}
				_, err = tx.Exec(ctx, `INSERT INTO embedding_checkpoints(document_id,revision,model,ordinal,content_hash,vector,dimension) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(document_id,revision,model,ordinal) DO UPDATE SET content_hash=EXCLUDED.content_hash,vector=EXCLUDED.vector,dimension=EXCLUDED.dimension`, t.ID, t.Revision, model, i, core.Hash(chunks[i].Content), raw, len(vectors[j]))
				if err != nil {
					return err
				}
			}
			_, err := tx.Exec(ctx, "UPDATE documents SET progress=$1 WHERE id=$2", 0.35+0.6*float64(end)/float64(len(chunks)), t.ID)
			return err
		})
		if err != nil {
			return err
		}
	}
	return w.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if err := owns(ctx, tx, t); err != nil {
			return err
		}
		rows, err := core.Rows(ctx, tx, "SELECT ordinal,vector,dimension,content_hash FROM embedding_checkpoints WHERE document_id=$1 AND revision=$2 AND model=$3 ORDER BY ordinal", t.ID, t.Revision, model)
		if err != nil {
			return err
		}
		if len(rows) != len(chunks) {
			return fmt.Errorf("incomplete vector checkpoints")
		}
		if _, err = tx.Exec(ctx, "DELETE FROM chunks WHERE document_id=$1", t.ID); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM images WHERE document_id=$1", t.ID); err != nil {
			return err
		}
		parsed, err := core.One(ctx, tx, "SELECT images_json FROM parsed_documents WHERE document_id=$1 AND revision=$2", t.ID, t.Revision)
		if err != nil {
			return err
		}
		if parsed == nil {
			return fmt.Errorf("missing parsed revision")
		}
		var images []ImageRecord
		if err = json.Unmarshal([]byte(parsed["images_json"].(string)), &images); err != nil {
			return err
		}
		for _, image := range images {
			positions, err := json.Marshal(image.Positions)
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, "INSERT INTO images(id,document_id,file_path,mime_type,page,caption,positions) VALUES($1,$2,$3,$4,$5,$6,$7)", image.ID, t.ID, image.FilePath, image.Mime, image.Page, image.Caption, string(positions)); err != nil {
				return err
			}
		}
		var expectedDimension any
		for i, row := range rows {
			dimension := row["dimension"]
			if i == 0 {
				expectedDimension = dimension
			}
			if dimension != expectedDimension {
				return fmt.Errorf("embedding dimensions differ")
			}
			if row["content_hash"] != core.Hash(chunks[i].Content) {
				return fmt.Errorf("checkpoint content differs")
			}
			positions, err := json.Marshal(chunks[i].Positions)
			if err != nil {
				return err
			}
			refs, err := json.Marshal(chunks[i].ImageRefs)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `INSERT INTO chunks(id,document_id,ordinal,content,page,positions,image_refs,embedding,embedding_dim,embedding_model) VALUES($1,$2,$3,$4,$5,$6,$7,kbase_vector_from_bytes($8,$9),$9,$10)`, core.ID(), t.ID, i, chunks[i].Content, chunks[i].Page, string(positions), string(refs), row["vector"], row["dimension"], model)
			if err != nil {
				return err
			}
		}
		if _, err = tx.Exec(ctx, `UPDATE documents SET ingestion_status='COMPLETED',progress=1,progress_msg='解析及向量化完成',chunk_count=$1,image_count=$4,updated_at=$2,published_revision=revision,published_name=name,retry_at=0,retry_count=0,lease_token=NULL,lease_until=NULL,ingestion_stage='parse' WHERE id=$3`, len(chunks), core.Now(), t.ID, len(images)); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM embedding_checkpoints WHERE document_id=$1", t.ID); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM parsed_documents WHERE document_id=$1", t.ID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "UPDATE libraries SET updated_at=$1 WHERE id=$2", core.Now(), t.Library)
		return err
	})
}
