package workspaceevaluation

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	permissionresponse "ragflow/internal/permission/response"
	"ragflow/internal/service"
	"ragflow/internal/service/dataset"

	"gorm.io/gorm"
)

const maxQueryLength = 500

var ErrInvalidQuery = errors.New("query must contain between 1 and 500 characters")
var ErrInvalidScope = errors.New("select at least one unique document library")

type RunRequest struct {
	DatasetIDs []string `json:"dataset_ids"`
	Query      string   `json:"query"`
}

// Service connects the workspace's evaluation history with the production retrieval path.
type Service struct {
	datasets *dataset.DatasetService
}

func NewService() *Service {
	return &Service{datasets: dataset.NewDatasetService()}
}

func (s *Service) Run(ctx context.Context, req RunRequest) (*entity.WorkspaceEvaluation, error) {
	query := strings.TrimSpace(req.Query)
	if query == "" || utf8.RuneCountInString(query) > maxQueryLength {
		return nil, ErrInvalidQuery
	}

	datasets, err := authorizeScope(ctx, req.DatasetIDs)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(datasets))
	libraries := make([]entity.WorkspaceEvaluationLibrary, 0, len(datasets))
	for _, dataset := range datasets {
		if strings.TrimSpace(dataset.EmbdID) == "" {
			return nil, fmt.Errorf("dataset %q has no configured embedding model", dataset.Name)
		}
		ids = append(ids, dataset.ID)
		libraries = append(libraries, entity.WorkspaceEvaluationLibrary{ID: dataset.ID, Name: dataset.Name})
	}
	teamID := permission.TenantIDFromContext(ctx)
	team, err := dao.NewTenantDAO().GetByID(ctx, dao.DB, teamID)
	if err != nil {
		return nil, err
	}
	teamName := teamID
	if team.Name != nil && *team.Name != "" {
		teamName = *team.Name
	}

	rerankRef, err := resolveRerankReference(ctx)
	if err != nil {
		return nil, err
	}
	searchRequest := &service.SearchDatasetsRequest{
		DatasetIDs:             ids,
		Question:               query,
		Page:                   new(1),
		PageSize:               new(5),
		RerankCandidatesCount:  new(100),
		KNNTopK:                new(1024),
		KNNNumCandidates:       new(2048),
		SimilarityThreshold:    new(0.2),
		VectorSimilarityWeight: new(0.5),
		IncludeCompiledChunks:  new(false),
	}
	if rerankRef != "" {
		searchRequest.RerankID = &rerankRef
	}

	response, err := s.datasets.SearchDatasets(ctx, searchRequest)
	if err != nil {
		return nil, err
	}
	results, err := projectResults(response.Chunks, libraries)
	if err != nil {
		return nil, err
	}
	if err := authorizeResults(ctx, ids, results); err != nil {
		return nil, err
	}

	record := &entity.WorkspaceEvaluation{
		ID:         common.GenerateUUID(),
		UserID:     permission.UserIDFromContext(ctx),
		TeamID:     teamID,
		TeamName:   teamName,
		DatasetIDs: ids,
		Libraries:  libraries,
		Query:      query,
		Results:    results,
	}
	if err := dao.DB.WithContext(ctx).Create(record).Error; err != nil {
		return nil, err
	}
	return record, nil
}

func (s *Service) Save(ctx context.Context, id string) (*entity.WorkspaceEvaluation, error) {
	if err := checkTeam(ctx); err != nil {
		return nil, err
	}
	var record entity.WorkspaceEvaluation
	err := ownRecords(ctx).Where("id = ?", id).Take(&record).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, permission.ErrResourceNotFound
	}
	if err != nil {
		return nil, err
	}

	if err := authorizeRecord(ctx, &record); err != nil {
		return nil, err
	}
	if !record.Saved {
		if err := ownRecords(ctx).Where("id = ?", id).Update("saved", true).Error; err != nil {
			return nil, err
		}
		record.Saved = true
	}
	return &record, nil
}

func (s *Service) List(ctx context.Context) ([]entity.WorkspaceEvaluation, error) {
	if err := checkTeam(ctx); err != nil {
		return nil, err
	}

	var records []entity.WorkspaceEvaluation
	if err := ownRecords(ctx).
		Where("saved = ?", true).
		Order("created_at DESC, id DESC").
		Find(&records).Error; err != nil {
		return nil, err
	}

	visible := make([]entity.WorkspaceEvaluation, 0, len(records))
	for _, record := range records {
		if err := authorizeRecord(ctx, &record); err != nil {
			if permissionresponse.IsPermissionError(err) || errors.Is(err, ErrInvalidScope) {
				continue
			}
			return nil, err
		}
		visible = append(visible, record)
	}
	return visible, nil
}

func ownRecords(ctx context.Context) *gorm.DB {
	return dao.DB.WithContext(ctx).Model(&entity.WorkspaceEvaluation{}).
		Where("user_id = ? AND team_id = ?", permission.UserIDFromContext(ctx), permission.TenantIDFromContext(ctx))
}

func checkTeam(ctx context.Context) error {
	return permission.NewDatabaseChecker(dao.DB).CheckTenant(ctx, permission.TenantIDFromContext(ctx), permission.TenantMember)
}

func authorizeScope(ctx context.Context, datasetIDs []string) ([]*entity.Knowledgebase, error) {
	if err := checkTeam(ctx); err != nil {
		return nil, err
	}
	if len(datasetIDs) == 0 {
		return nil, ErrInvalidScope
	}
	seen := make(map[string]bool, len(datasetIDs))
	for _, id := range datasetIDs {
		if id == "" || seen[id] {
			return nil, ErrInvalidScope
		}
		seen[id] = true
	}

	teamID := permission.TenantIDFromContext(ctx)
	records, err := service.LoadAuthorizedKBs(ctx, dao.DB, permission.NewDatabaseChecker(dao.DB), dao.NewKnowledgebaseDAO(), datasetIDs, permission.OperationUse)
	if err != nil {
		return nil, err
	}

	for index, record := range records {
		if record == nil || record.ID != datasetIDs[index] || record.TenantID != teamID {
			return nil, permission.ErrPermissionDenied
		}
	}
	return records, nil
}

func authorizeRecord(ctx context.Context, record *entity.WorkspaceEvaluation) error {
	if _, err := authorizeScope(ctx, record.DatasetIDs); err != nil {
		return err
	}
	return authorizeResults(ctx, record.DatasetIDs, record.Results)
}

func authorizeResults(ctx context.Context, datasetIDs []string, results []entity.WorkspaceEvaluationResult) error {
	if len(results) == 0 {
		return nil
	}
	expected := make(map[string]string, len(results))
	for _, result := range results {
		if libraryID, exists := expected[result.DocumentID]; exists && libraryID != result.LibraryID {
			return permission.ErrPermissionDenied
		}
		expected[result.DocumentID] = result.LibraryID
	}
	docIDs := make([]string, 0, len(expected))
	for id := range expected {
		docIDs = append(docIDs, id)
	}

	readableIDs, err := service.ListReadableDocumentIDs(ctx, datasetIDs, docIDs)
	if err != nil {
		return err
	}
	if len(readableIDs) != len(expected) {
		return permission.ErrPermissionDenied
	}

	documents, err := dao.NewDocumentDAO().GetByIDs(ctx, dao.DB, readableIDs)
	if err != nil {
		return err
	}
	if len(documents) != len(expected) {
		return permission.ErrPermissionDenied
	}
	for _, document := range documents {
		if expected[document.ID] != document.KbID {
			return permission.ErrPermissionDenied
		}
	}
	return nil
}

func resolveRerankReference(ctx context.Context) (string, error) {
	ref, err := service.NewModelFactory().DefaultModelReference(ctx, entity.ModelTypeRerank)
	if err == nil {
		return ref, nil
	}
	if !errors.Is(err, service.ErrNoDefaultModel) {
		return "", err
	}

	// Team members without their own default can use the owning team's default.
	// SearchDatasets still resolves the model under the requesting user's identity.
	owner, err := dao.NewUserTenantDAO().GetOwnerByTenantID(ctx, dao.DB, permission.TenantIDFromContext(ctx))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(owner.RerankID), nil
}

func projectResults(chunks []map[string]interface{}, libraries []entity.WorkspaceEvaluationLibrary) ([]entity.WorkspaceEvaluationResult, error) {
	libraryNames := make(map[string]string, len(libraries))
	for _, library := range libraries {
		libraryNames[library.ID] = library.Name
	}

	results := make([]entity.WorkspaceEvaluationResult, 0, min(len(chunks), 5))
	for _, chunk := range chunks[:min(len(chunks), 5)] {
		// Decode the existing search API's float representation (including PyFloat64)
		// and image coordinates without altering their values or scores.
		raw, err := json.Marshal(chunk)
		if err != nil {
			return nil, err
		}
		var data struct {
			Score     *float64               `json:"similarity"`
			ImageID   string                 `json:"image_id"`
			Positions [][]float64            `json:"positions"`
			ImageRefs []entity.ChunkImageRef `json:"image_refs"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			return nil, fmt.Errorf("decode retrieval result: %w", err)
		}
		chunkID := common.FirstEngineString(chunk["id"])
		documentID := common.FirstEngineString(chunk["document_id"])
		libraryID := common.FirstEngineString(chunk["dataset_id"])
		libraryName, allowed := libraryNames[libraryID]
		if !allowed {
			return nil, permission.ErrPermissionDenied
		}
		if chunkID == "" || documentID == "" || data.Score == nil {
			return nil, errors.New("retrieval result is missing its source or similarity")
		}
		result := entity.WorkspaceEvaluationResult{
			ID:           chunkID,
			DocumentID:   documentID,
			DocumentName: common.FirstEngineString(chunk["document_keyword"]),
			LibraryID:    libraryID,
			LibraryName:  libraryName,
			Snippet:      common.FirstEngineString(chunk["content"]),
			Score:        *data.Score,
			Positions:    data.Positions,
			ImageID:      data.ImageID,
			ImageRefs:    data.ImageRefs,
		}
		setResultLocation(&result)
		results = append(results, result)
	}
	return results, nil
}

func setResultLocation(result *entity.WorkspaceEvaluationResult) {
	switch strings.ToLower(filepath.Ext(result.DocumentName)) {
	case ".pdf", ".ppt", ".pptx":
		if len(result.Positions) > 0 && len(result.Positions[0]) > 0 {
			result.Page = int(result.Positions[0][0])
		}
	}
	if len(result.ImageRefs) > 0 {
		ref := result.ImageRefs[0]
		result.ImageID = ref.ImageID
		if ref.Page > 0 {
			result.Page = ref.Page
		}
		result.Image = ref.Caption
		if result.Image == "" {
			result.Image = fmt.Sprintf("文本偏移 %d", ref.TextOffset)
		}
	} else if result.ImageID != "" {
		result.Image = "关联图片"
	}
}
