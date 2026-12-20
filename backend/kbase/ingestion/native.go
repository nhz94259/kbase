package ingestion

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"ragflow/backend/kbase/core"
	"ragflow/internal/deepdoc/parser/pdf"
	nativeanalyzer "ragflow/internal/deepdoc/parser/pdf/inference/native_analyzer"
	"ragflow/internal/entity"
	"ragflow/internal/parser/media"
	"ragflow/internal/parser/parser"
	"ragflow/internal/utility"
)

type ImageRecord struct {
	ID        string      `json:"id"`
	FilePath  string      `json:"file_path"`
	Mime      string      `json:"mime_type"`
	Page      *int        `json:"page"`
	Caption   string      `json:"caption"`
	Positions [][]float64 `json:"positions"`
}

var nativeOnce sync.Once
var nativeErr error

func modelDirectory() string {
	if p := os.Getenv("WORKSPACE_DEEPDOC_MODEL_DIR"); p != "" {
		return p
	}
	return "internal/rag/res/deepdoc"
}
func initializeNative() error {
	nativeOnce.Do(func() { nativeErr = nativeanalyzer.Register(modelDirectory(), 0.5) })
	return nativeErr
}

type mediaCache struct {
	scope string
	mu    sync.Mutex
	items map[string][]byte
}

func (c *mediaCache) Put(_ context.Context, format, mime string, data []byte) (entity.MediaRef, error) {
	hash := core.Hash(string(data))
	ref := entity.MediaRef{Format: format, Kind: entity.MediaKindKV, Scope: c.scope, SHA256: hash, MIME: mime, Size: int64(len(data))}
	if _, err := media.ValidatePayload(data, ref); err != nil {
		return ref, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.items[hash] = append([]byte(nil), data...)
	return ref, nil
}
func (c *mediaCache) Get(_ context.Context, ref entity.MediaRef) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if ref.Scope != c.scope {
		return nil, fmt.Errorf("media scope mismatch")
	}
	data, ok := c.items[ref.SHA256]
	if !ok {
		return nil, fmt.Errorf("media not found")
	}
	return media.ValidatePayload(data, ref)
}
func positionsFromItem(item map[string]any, pdfDoc bool) ([][]float64, *int) {
	positions := [][]float64{}
	raw, err := json.Marshal(item["positions"])
	if err == nil {
		_ = json.Unmarshal(raw, &positions)
	}
	if positions == nil {
		positions = [][]float64{}
	}
	var page *int
	if len(positions) > 0 && len(positions[0]) >= 5 {
		n := int(positions[0][0])
		if n > 0 {
			page = &n
		}
		if pdfDoc {
			for _, p := range positions {
				if len(p) == 5 {
					p[2], p[3] = p[3], p[2]
				}
			}
		}
	}
	if page == nil {
		raw, err := json.Marshal(item["page_number"])
		var n int
		if err == nil && json.Unmarshal(raw, &n) == nil && n > 0 {
			page = &n
		}
	}
	return positions, page
}
func tableText(table *entity.TableData) string {
	if table == nil {
		return ""
	}
	lines := []string{}
	for _, row := range table.Grid {
		fields := []string{}
		for _, cell := range row {
			fields = append(fields, cell.Text)
		}
		lines = append(lines, strings.Join(fields, " | "))
	}
	return strings.Join(lines, "\n")
}
func ocrText(ctx context.Context, data []byte) (string, error) {
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	analyzer, err := nativeanalyzer.NewAnalyzer(modelDirectory(), 0.5)
	if err != nil {
		return "", err
	}
	boxes := pdf.OCRImage(ctx, img, analyzer, 1)
	texts := []string{}
	for _, box := range boxes {
		if strings.TrimSpace(box.Text) != "" {
			texts = append(texts, box.Text)
		}
	}
	return strings.Join(texts, "\n"), nil
}
func complexChunks(ctx context.Context, dir, name string, data []byte) (chunks []Chunk, records []ImageRecord, err error) {
	if err = initializeNative(); err != nil {
		return nil, nil, err
	}
	cache := &mediaCache{scope: core.ID(), items: make(map[string][]byte)}
	ctx = media.WithCache(ctx, cache)
	p, _, err := parser.GetParser(utility.FilenameType(name), data)
	if err != nil {
		return nil, nil, err
	}
	result := p.ParseWithResult(ctx, name, data)
	if result.Err != nil {
		return nil, nil, result.Err
	}
	chunks = []Chunk{}
	records = []ImageRecord{}
	createdPaths := []string{}
	defer func() {
		if err != nil {
			for _, p := range createdPaths {
				os.Remove(p)
			}
		}
	}()
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, nil, err
	}
	isPDF := strings.EqualFold(filepath.Ext(name), ".pdf")
	for _, typed := range result.JSON {
		item := typed.ToMap()
		text, _ := item["text"].(string)
		if table, ok := item["table"].(*entity.TableData); ok {
			text = tableText(table)
		}
		positions, page := positionsFromItem(item, isPDF)
		refs := []map[string]any{}
		if imageItem, ok := typed.(parser.ImageItem); ok {
			var payload []byte
			var mimeType string
			if imageItem.Media != nil {
				payload, err = cache.Get(ctx, *imageItem.Media)
				mimeType = imageItem.Media.MIME
			} else if imageItem.Image != "" {
				if strings.HasPrefix(imageItem.Image, "data:") {
					var valid bool
					mimeType, payload, valid = media.DecodeDataImageSource(imageItem.Image)
					if !valid {
						err = fmt.Errorf("invalid image source")
					}
				} else {
					payload, err = base64.StdEncoding.DecodeString(imageItem.Image)
				}
			}
			if err != nil {
				return nil, nil, err
			}
			if len(payload) > 0 {
				if mimeType == "" {
					mimeType = media.DetectImageMIME(payload)
				}
				if text == "" {
					text, err = ocrText(ctx, payload)
					if err != nil {
						return nil, nil, err
					}
				}
				if strings.TrimSpace(text) == "" {
					text = "原始图片"
				}
				exts, _ := mime.ExtensionsByType(mimeType)
				ext := ".img"
				if len(exts) > 0 {
					ext = exts[0]
				}
				id := core.ID()
				file := id + ext
				if err = os.WriteFile(filepath.Join(dir, file), payload, 0600); err != nil {
					return nil, nil, err
				}
				createdPaths = append(createdPaths, filepath.Join(dir, file))
				records = append(records, ImageRecord{ID: id, FilePath: file, Mime: mimeType, Page: page, Caption: text, Positions: positions})
				ref := map[string]any{"image_id": id, "text_offset": 0, "caption": text, "positions": positions}
				if page != nil {
					ref["page"] = *page
				}
				refs = append(refs, ref)
			}
		}
		part := makeChunks(text)
		for i := range part {
			part[i].Page = page
			part[i].Positions = positions
			if i == 0 {
				part[i].ImageRefs = refs
			}
		}
		chunks = append(chunks, part...)
	}
	if isPDF {
		extra, images, imageErr := pdfImages(ctx, dir, data, records)
		if imageErr != nil {
			return nil, nil, imageErr
		}
		chunks = append(chunks, extra...)
		records = append(records, images...)
		for _, image := range images {
			createdPaths = append(createdPaths, filepath.Join(dir, image.FilePath))
		}
	}
	if len(chunks) == 0 {
		return nil, nil, fmt.Errorf("没有提取到可向量化的文本")
	}
	return chunks, records, nil
}
