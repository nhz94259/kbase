package ingestion

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"

	"ragflow/backend/kbase/core"
	"ragflow/internal/deepdoc/parser/pdf/pdfium"
)

// Preserve embedded PDF image positions even if layout recognition describes
// the image only as text. Crop from the same rotated PDFium display page.
func pdfImages(ctx context.Context, dir string, data []byte, existing []ImageRecord) (chunks []Chunk, records []ImageRecord, err error) {
	doc, err := pdfium.OpenDocument(data)
	if err != nil {
		return nil, nil, err
	}
	defer doc.Close()
	count, err := doc.PageCount()
	if err != nil {
		return nil, nil, err
	}
	chunks = []Chunk{}
	records = []ImageRecord{}
	paths := []string{}
	defer func() {
		if err != nil {
			for _, p := range paths {
				os.Remove(p)
			}
		}
	}()
	for pg := 0; pg < count; pg++ {
		if err = ctx.Err(); err != nil {
			return nil, nil, err
		}
		regions, err := doc.ExtractPageImageRegions(pg)
		if err != nil {
			return nil, nil, err
		}
		if len(regions) == 0 {
			continue
		}
		var raster *image.RGBA
		for _, region := range regions {
			if len(records) >= 128 {
				return chunks, records, nil
			}
			page := pg + 1
			duplicate := false
			for _, old := range existing {
				if old.Page == nil || *old.Page != page {
					continue
				}
				for _, p := range old.Positions {
					if len(p) < 5 {
						continue
					}
					x := math.Max(0, math.Min(region.X1, p[3])-math.Max(region.X0, p[1]))
					y := math.Max(0, math.Min(region.Y1, p[4])-math.Max(region.Y0, p[2]))
					if x*y > 0.7*(region.X1-region.X0)*(region.Y1-region.Y0) {
						duplicate = true
						break
					}
				}
			}
			if duplicate {
				continue
			}
			if raster == nil {
				raster, err = pdfium.RenderPage(data, pg, 144)
				if err != nil {
					return nil, nil, err
				}
			}
			rect := image.Rect(int(math.Floor(region.X0*2)), int(math.Floor(region.Y0*2)), int(math.Ceil(region.X1*2)), int(math.Ceil(region.Y1*2))).Intersect(raster.Bounds())
			if rect.Empty() {
				continue
			}
			var buffer bytes.Buffer
			if err = png.Encode(&buffer, raster.SubImage(rect)); err != nil {
				return nil, nil, err
			}
			text, err := ocrText(ctx, buffer.Bytes())
			if err != nil {
				return nil, nil, err
			}
			if text == "" {
				text = "PDF 内嵌图片"
			}
			id := core.ID()
			file := id + ".png"
			target := filepath.Join(dir, file)
			if err = os.WriteFile(target, buffer.Bytes(), 0600); err != nil {
				return nil, nil, err
			}
			paths = append(paths, target)
			positions := [][]float64{{float64(page), region.X0, region.Y0, region.X1, region.Y1}}
			records = append(records, ImageRecord{ID: id, FilePath: file, Mime: "image/png", Page: &page, Caption: text, Positions: positions})
			refs := []map[string]any{{"image_id": id, "text_offset": 0, "caption": text, "page": page, "positions": positions}}
			parts := makeChunks(text)
			for i := range parts {
				parts[i].Page = &page
				parts[i].Positions = positions
				if i == 0 {
					parts[i].ImageRefs = refs
				}
			}
			chunks = append(chunks, parts...)
		}
	}
	return chunks, records, nil
}
