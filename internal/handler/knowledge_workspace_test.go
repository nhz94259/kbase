package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	"ragflow/internal/service"
	"ragflow/internal/service/dataset"
	"ragflow/internal/testutil"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestWorkspaceTeamRoutesPersistAndEnforceRoles(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+url.QueryEscape(t.Name())+"?mode=memory&cache=shared"), &gorm.Config{Logger: testutil.NewDBLogger()})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	if err := db.AutoMigrate(&entity.User{}, &entity.Tenant{}, &entity.UserTenant{}, &entity.File{},
		&entity.Knowledgebase{}, &entity.Document{}, &entity.TenantModelProvider{}, &entity.TenantModelInstance{},
		&entity.TenantModel{}, &entity.UserCanvas{}, &entity.Connector{}, &entity.Connector2Kb{}); err != nil {
		t.Fatal(err)
	}
	oldDB := dao.DB
	dao.DB = db
	t.Cleanup(func() { dao.DB = oldDB })
	status := string(entity.StatusValid)
	for _, user := range []entity.User{
		{ID: "owner", Nickname: "Owner", Email: "owner@example.test", Status: &status},
		{ID: "editor", Nickname: "Editor", Email: "editor@example.test", Status: &status},
		{ID: "reader", Nickname: "Reader", Email: "reader@example.test", Status: &status},
		{ID: "outsider", Nickname: "Outsider", Email: "outsider@example.test", Status: &status},
	} {
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
	}
	router := gin.New()
	router.Use(func(c *gin.Context) {
		userID := c.GetHeader("X-Test-User")
		c.Request = c.Request.WithContext(permission.WithIdentity(c.Request.Context(), userID, ""))
		if c.GetHeader("X-Test-API-Token") != "" {
			c.Set("auth_via_api_token", true)
		}
	})
	router.Use(WorkspaceTeamMiddleware())
	h := &TenantHandler{tenantService: &service.TenantService{}, datasetService: dataset.NewDatasetService()}
	group := router.Group("/api/v1/knowledge-workspace/teams")
	group.GET("", h.WorkspaceListTeams)
	group.POST("", h.WorkspaceCreateTeam)
	group.GET("/:team_id/members", h.WorkspaceListMembers)
	group.POST("/:team_id/members", h.WorkspaceAddMember)
	group.PATCH("/:team_id/members/:user_id", h.WorkspaceUpdateMemberRole)
	group.GET("/:team_id/libraries", h.WorkspaceListLibraries)
	group.POST("/:team_id/libraries", h.WorkspaceCreateLibrary)
	// These route probes isolate the production middleware. Native handlers
	// perform their own resource permission checks in addition to this gate.
	router.GET("/api/v1/datasets/:dataset_id/documents", func(c *gin.Context) { common.RespondSuccess(c, nil, "success") })
	router.POST("/api/v1/datasets/:dataset_id/documents", func(c *gin.Context) { common.RespondSuccess(c, nil, "success") })
	docHandler := &DocumentHandler{datasetService: h.datasetService}
	router.POST("/api/v1/datasets/:dataset_id/documents/parse", func(c *gin.Context) {
		if docHandler.ensureWorkspaceEmbedding(c, c.Param("dataset_id")) {
			common.RespondSuccess(c, nil, "success")
		}
	})
	router.GET("/api/v1/providers", func(c *gin.Context) { common.RespondSuccess(c, nil, "success") })
	router.GET("/api/v1/files", func(c *gin.Context) { common.RespondSuccess(c, nil, "success") })

	type wireResponse struct {
		Code common.ErrorCode `json:"code"`
		Data json.RawMessage  `json:"data"`
	}
	call := func(user, method, path, teamHeader, body string, token bool) wireResponse {
		t.Helper()
		req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Test-User", user)
		if teamHeader != "" {
			req.Header.Set(workspaceTeamHeader, teamHeader)
		}
		if token {
			req.Header.Set("X-Test-API-Token", "1")
		}
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, req)
		var response wireResponse
		if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil {
			t.Fatalf("decode %s %s response: %s", method, path, recorder.Body.String())
		}
		return response
	}
	const path = "/api/v1/knowledge-workspace/teams"
	expectCode := func(response wireResponse, code common.ErrorCode) {
		t.Helper()
		if response.Code != code {
			t.Fatalf("response code=%d, want %d, data=%s", response.Code, code, response.Data)
		}
	}
	newTeam := func(name string) service.WorkspaceTeam {
		resp := call("owner", http.MethodPost, path, "", "{\"name\":\""+name+"\",\"description\":\"真实描述\"}", false)
		expectCode(resp, common.CodeSuccess)
		var team service.WorkspaceTeam
		if err := json.Unmarshal(resp.Data, &team); err != nil || team.ID == "" || team.Description != "真实描述" || team.Role != "owner" {
			t.Fatalf("created team=%+v, err=%v", team, err)
		}
		return team
	}
	team := newTeam("研发团队")
	other := newTeam("运营团队")
	teamPath := path + "/" + team.ID
	otherPath := path + "/" + other.ID
	var teams []service.WorkspaceTeam
	res := call("owner", http.MethodGet, path, "", "", false)
	expectCode(res, common.CodeSuccess)
	if err := json.Unmarshal(res.Data, &teams); err != nil || len(teams) != 2 {
		t.Fatalf("list teams=%+v err=%v", teams, err)
	}
	var roots int64
	if err := db.Model(&entity.File{}).Where("tenant_id = ? AND id = parent_id", team.ID).Count(&roots).Error; err != nil || roots != 1 {
		t.Fatalf("team root count=%d err=%v", roots, err)
	}
	expectCode(call("owner", http.MethodGet, path, "", "", true), common.CodeForbidden)
	expectCode(call("outsider", http.MethodGet, teamPath+"/libraries", "", "", false), common.CodeForbidden)
	expectCode(call("owner", http.MethodPost, teamPath+"/members", "", `{"email":"editor@example.test","role":"normal"}`, false), common.CodeSuccess)
	expectCode(call("owner", http.MethodPost, teamPath+"/members", "", `{"email":"reader@example.test","role":"reader"}`, false), common.CodeSuccess)
	expectCode(call("owner", http.MethodPatch, teamPath+"/members/owner", "", `{"role":"reader"}`, false), common.CodeForbidden)
	expectCode(call("editor", http.MethodPatch, teamPath+"/members/reader", "", `{"role":"admin"}`, false), common.CodeForbidden)
	expectCode(call("reader", http.MethodGet, teamPath+"/members", "", "", false), common.CodeSuccess)

	res = call("editor", http.MethodPost, teamPath+"/libraries", "", `{"name":"试验文档库","description":"资料"}`, false)
	expectCode(res, common.CodeSuccess)
	var library workspaceLibrary
	if err := json.Unmarshal(res.Data, &library); err != nil || library.TeamID != team.ID || library.Description != "资料" {
		t.Fatalf("created library=%+v err=%v", library, err)
	}
	var kb entity.Knowledgebase
	if err := db.Take(&kb, "id = ?", library.ID).Error; err != nil || kb.Permission != string(entity.TenantPermissionTeam) || kb.CreatedBy != "editor" {
		t.Fatalf("persisted library=%+v err=%v", kb, err)
	}
	expectCode(call("reader", http.MethodGet, teamPath+"/libraries", "", "", false), common.CodeSuccess)
	expectCode(call("reader", http.MethodPost, teamPath+"/libraries", "", `{"name":"Forbidden"}`, false), common.CodeForbidden)

	nativePath := "/api/v1/datasets/" + library.ID + "/documents"
	expectCode(call("reader", http.MethodGet, nativePath, team.ID, "", false), common.CodeSuccess)
	expectCode(call("reader", http.MethodPost, nativePath, team.ID, "", false), common.CodeForbidden)
	expectCode(call("owner", http.MethodGet, nativePath, other.ID, "", false), common.CodeForbidden)
	expectCode(call("reader", http.MethodGet, nativePath, team.ID, "", true), common.CodeForbidden)
	expectCode(call("reader", http.MethodGet, "/api/v1/providers", team.ID, "", false), common.CodeForbidden)
	expectCode(call("owner", http.MethodGet, "/api/v1/providers", team.ID, "", false), common.CodeSuccess)
	expectCode(call("owner", http.MethodGet, "/api/v1/files", team.ID, "", false), common.CodeArgumentError)

	// A library created before model setup can bind the team's later default.
	if kb.EmbdID == "" {
		parsePath := nativePath + "/parse"
		expectCode(call("editor", http.MethodPost, parsePath, team.ID, "", false), common.CodeDataError)
		model := "BAAI/bge-large-zh-v1.5@Builtin"
		if err := db.Model(&entity.UserTenant{}).
			Where("tenant_id = ? AND user_id = ?", team.ID, "owner").
			Update("embd_id", model).Error; err != nil {
			t.Fatal(err)
		}
		expectCode(call("editor", http.MethodPost, parsePath, team.ID, "", false), common.CodeSuccess)
		if err := db.Take(&kb, "id = ?", library.ID).Error; err != nil || kb.EmbdID != model {
			t.Fatalf("workspace embedding=%q err=%v", kb.EmbdID, err)
		}
		// Later default changes must never silently change an indexed library.
		if err := db.Model(&entity.UserTenant{}).
			Where("tenant_id = ? AND user_id = ?", team.ID, "owner").
			Update("embd_id", "BAAI/bge-m3@Builtin").Error; err != nil {
			t.Fatal(err)
		}
		expectCode(call("editor", http.MethodPost, parsePath, team.ID, "", false), common.CodeSuccess)
		if err := db.Take(&kb, "id = ?", library.ID).Error; err != nil || kb.EmbdID != model {
			t.Fatalf("existing embedding unexpectedly replaced=%q err=%v", kb.EmbdID, err)
		}
	}

	expectCode(call("owner", http.MethodPatch, teamPath+"/members/editor", "", `{"role":"reader"}`, false), common.CodeSuccess)
	expectCode(call("editor", http.MethodPost, nativePath, team.ID, "", false), common.CodeForbidden)
	expectCode(call("editor", http.MethodGet, otherPath+"/libraries", "", "", false), common.CodeForbidden)
}
