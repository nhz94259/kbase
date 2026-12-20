//go:build !ee

package workspaceevaluation

import (
	"errors"
	"strings"
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	"ragflow/internal/testutil"
)

func TestWorkspaceProjectResultsPreservesRankingAndImageLocations(t *testing.T) {
	libraries := []entity.WorkspaceEvaluationLibrary{{ID: "library", Name: "产品技术手册"}}
	chunks := []map[string]interface{}{
		{
			"id":               "chunk-1",
			"document_id":      "document",
			"document_keyword": "手册.pdf",
			"dataset_id":       "library",
			"content":          "设备接线",
			"similarity":       common.PyFloat64(1.25),
			"positions":        [][]float64{{2, 10, 20, 30, 40}},
			"image_refs": []entity.ChunkImageRef{
				{ImageID: "library-figure", Caption: "接线示意", TextOffset: 4, Page: 2, Positions: [][]float64{{2, 10, 20, 30, 40}}},
			},
		},
		{
			"id":               "chunk-2",
			"document_id":      "document",
			"document_keyword": "手册.pdf",
			"dataset_id":       "library",
			"content":          "注意事项",
			"similarity":       common.PyFloat64(0.48),
		},
	}
	got, err := projectResults(chunks, libraries)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].ID != "chunk-1" || got[1].ID != "chunk-2" ||
		got[0].Score != 1.25 || got[1].Score != 0.48 ||
		got[0].LibraryName != libraries[0].Name || got[0].Snippet != "设备接线" {
		t.Fatalf("retrieval projection changed source, order or scores: %#v", got)
	}
	first := got[0]
	if first.Page != 2 || first.ImageID != "library-figure" ||
		len(first.ImageRefs) != 1 || first.ImageRefs[0].TextOffset != 4 ||
		len(first.Positions) != 1 || first.Positions[0][0] != 2 {
		t.Fatalf("missing original image metadata: %#v", first)
	}

	chunks[1]["dataset_id"] = "foreign"
	if _, err := projectResults(chunks, libraries); !errors.Is(err, permission.ErrPermissionDenied) {
		t.Fatalf("out-of-scope engine hit was returned: %v", err)
	}
}

func TestWorkspaceEvaluationHistoryIsPrivateAndRechecksScope(t *testing.T) {
	db := evaluationTestDB(t)
	status := string(entity.StatusValid)

	for _, row := range []entity.UserTenant{
		{ID: "member-a", UserID: "member", TenantID: "team-a", Role: string(permission.RoleReader), Status: &status},
		{ID: "member-b", UserID: "member", TenantID: "team-b", Role: string(permission.RoleReader), Status: &status},
		{ID: "owner-a", UserID: "owner", TenantID: "team-a", Role: string(permission.RoleOwner), Status: &status},
		{ID: "owner-b", UserID: "owner", TenantID: "team-b", Role: string(permission.RoleOwner), Status: &status},
		{ID: "other-member", UserID: "other", TenantID: "team-a", Role: string(permission.RoleReader), Status: &status},
	} {
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, tenant := range []entity.Tenant{
		{ID: "team-a", Name: new("团队A"), Status: &status},
		{ID: "team-b", Name: new("团队B"), Status: &status},
	} {
		if err := db.Create(&tenant).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, row := range []entity.Knowledgebase{
		{ID: "library-a", TenantID: "team-a", Name: "库A", UserID: "owner", CreatedBy: "owner", Permission: string(entity.TenantPermissionTeam), Status: &status},
		{ID: "library-b", TenantID: "team-b", Name: "库B", UserID: "owner", CreatedBy: "owner", Permission: string(entity.TenantPermissionTeam), Status: &status},
	} {
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Create(&entity.Document{ID: "doc-a", KbID: "library-a", UserID: "owner", CreatedBy: "owner", Name: new("手册.pdf"), Status: &status, ParserConfig: entity.JSONMap{}}).Error; err != nil {
		t.Fatal(err)
	}

	svc := &Service{}
	member := permission.WithIdentity(t.Context(), "member", "team-a")
	other := permission.WithIdentity(t.Context(), "other", "team-a")
	moved := permission.WithIdentity(t.Context(), "member", "team-b")

	// The reader is a valid member of both teams. Selecting a foreign library
	// still must fail at the workspace boundary before retrieval begins.
	if _, err := svc.Run(member, RunRequest{DatasetIDs: []string{"library-a", "library-b"}, Query: "设备"}); !errors.Is(err, permission.ErrPermissionDenied) {
		t.Fatalf("cross-team query reached retrieval: %v", err)
	}

	libraries, err := authorizeScope(member, []string{"library-a"})
	if err != nil || len(libraries) != 1 {
		t.Fatalf("read-only member cannot evaluate a team library: %v", err)
	}
	if _, err := svc.Run(member, RunRequest{DatasetIDs: []string{"library-a"}, Query: "设备"}); err == nil || !strings.Contains(err.Error(), "embedding model") {
		t.Fatalf("query silently used an unconfigured model: %v", err)
	}
	record := entity.WorkspaceEvaluation{
		ID:         "run-a",
		UserID:     "member",
		TeamID:     "team-a",
		TeamName:   "团队A",
		DatasetIDs: []string{"library-a"},
		Libraries:  []entity.WorkspaceEvaluationLibrary{{ID: libraries[0].ID, Name: libraries[0].Name}},
		Query:      "设备",
		Results: []entity.WorkspaceEvaluationResult{
			{ID: "chunk-a", DocumentID: "doc-a", DocumentName: "手册.pdf", LibraryID: "library-a", LibraryName: "库A", Snippet: "设备数据", Score: 0.8},
		},
	}
	if err := db.Create(&record).Error; err != nil {
		t.Fatal(err)
	}
	if records, err := svc.List(member); err != nil || len(records) != 0 {
		t.Fatalf("unsaved evaluations must not enter history: records=%#v, err=%v", records, err)
	}

	if _, err := svc.Save(other, record.ID); !errors.Is(err, permission.ErrResourceNotFound) {
		t.Fatalf("another team member can save a foreign run: %v", err)
	}
	if _, err := svc.Save(moved, record.ID); !errors.Is(err, permission.ErrResourceNotFound) {
		t.Fatalf("another team can save a foreign run: %v", err)
	}
	saved, err := svc.Save(member, record.ID)
	if err != nil || !saved.Saved || saved.Results[0].Score != 0.8 {
		t.Fatalf("save did not preserve the recorded result: %#v, err=%v", saved, err)
	}
	if records, err := svc.List(member); err != nil || len(records) != 1 || !records[0].Saved {
		t.Fatalf("saved record is missing: records=%#v, err=%v", records, err)
	}
	if records, err := svc.List(other); err != nil || len(records) != 0 {
		t.Fatalf("history leaked to another member: records=%#v, err=%v", records, err)
	}
	if err := db.Model(&entity.Document{}).Where("id = ?", "doc-a").Update("status", "0").Error; err != nil {
		t.Fatal(err)
	}
	if records, err := svc.List(member); err != nil || len(records) != 0 {
		t.Fatalf("history has a now-unreadable document: records=%#v, err=%v", records, err)
	}
	if _, err := svc.Save(member, record.ID); !errors.Is(err, permission.ErrPermissionDenied) {
		t.Fatalf("save did not recheck changed document access: %v", err)
	}
}

func evaluationTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{Logger: testutil.NewDBLogger()})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	if err := db.AutoMigrate(&entity.Tenant{}, &entity.UserTenant{}, &entity.Knowledgebase{}, &entity.Document{}, &entity.WorkspaceEvaluation{}); err != nil {
		t.Fatal(err)
	}
	previous := dao.DB
	dao.DB = db
	t.Cleanup(func() {
		dao.DB = previous
		_ = sqlDB.Close()
	})
	return db
}
