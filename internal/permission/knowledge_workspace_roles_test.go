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

package permission

import (
	"errors"
	"net/url"
	"testing"

	"ragflow/internal/entity"
	"ragflow/internal/testutil"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestWorkspaceReaderCannotWriteIngestOrBypassCreatorOwnership(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:"+url.QueryEscape(t.Name())+"?mode=memory&cache=shared"), &gorm.Config{Logger: testutil.NewDBLogger()})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&entity.Knowledgebase{}, &entity.Document{}, &entity.UserTenant{}); err != nil {
		t.Fatal(err)
	}
	status := string(entity.StatusValid)
	for _, member := range []entity.UserTenant{
		{ID: "owner", UserID: "owner", TenantID: "team", Role: string(RoleOwner), Status: &status},
		{ID: "editor", UserID: "editor", TenantID: "team", Role: string(RoleNormal), Status: &status},
		{ID: "reader", UserID: "reader", TenantID: "team", Role: string(RoleReader), Status: &status},
	} {
		if err := db.Create(&member).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, kb := range []entity.Knowledgebase{
		{ID: "shared", UserID: "editor", TenantID: "team", CreatedBy: "editor", Name: "Shared", Permission: string(entity.TenantPermissionTeam), Status: &status},
		{ID: "private", UserID: "editor", TenantID: "team", CreatedBy: "editor", Name: "Private", Permission: string(entity.TenantPermissionMe), Status: &status},
	} {
		if err := db.Create(&kb).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&entity.Document{ID: kb.ID + "-document", UserID: "editor", CreatedBy: "editor", KbID: kb.ID, Status: &status, ParserConfig: entity.JSONMap{}}).Error; err != nil {
			t.Fatal(err)
		}
	}

	checker := newCommunityDatabaseChecker(db)
	readerCtx := WithIdentity(t.Context(), "reader", "team")
	if err := checker.CheckTenant(readerCtx, "team", TenantMember); err != nil {
		t.Fatal(err)
	}
	if err := checker.CheckTenant(readerCtx, "team", TenantEditor); err == nil {
		t.Fatal("reader cannot create datasets")
	}
	for _, ref := range []ResourceRef{
		{Kind: ResourceKindDataset, ID: "shared"},
		{Kind: ResourceKindDocument, ID: "shared-document"},
	} {
		for _, op := range []Operation{OperationRead, OperationUse} {
			if err := checker.CheckResource(readerCtx, ref, op); err != nil {
				t.Fatalf("reader %v %s: %v", ref, op, err)
			}
		}
		for _, op := range []Operation{OperationCreate, OperationUpdate, OperationDelete, OperationRun, OperationShare, OperationDeleteContent} {
			if err := checker.CheckResource(readerCtx, ref, op); !errors.Is(err, ErrPermissionDenied) {
				t.Fatalf("reader %v %s: got %v, want denied", ref, op, err)
			}
		}
	}
	scope, err := checker.QueryScope(readerCtx, ScopeQuery{Kind: ResourceKindDataset, Operation: OperationRead})
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	if err := scope.Apply(db.Model(&entity.Knowledgebase{})).Pluck("id", &ids).Error; err != nil || len(ids) != 1 || ids[0] != "shared" {
		t.Fatalf("reader scope=%v err=%v", ids, err)
	}
	editorCtx := WithIdentity(t.Context(), "editor", "team")
	if err := checker.CheckResource(editorCtx, ResourceRef{Kind: ResourceKindDataset, ID: "shared"}, OperationRun); err != nil {
		t.Fatalf("editor cannot ingest: %v", err)
	}
	if err := db.Model(&entity.UserTenant{}).Where("id = ?", "editor").Update("role", string(RoleReader)).Error; err != nil {
		t.Fatal(err)
	}
	for _, ref := range []ResourceRef{
		{Kind: ResourceKindDataset, ID: "shared"},
		{Kind: ResourceKindDataset, ID: "private"},
		{Kind: ResourceKindDocument, ID: "shared-document"},
		{Kind: ResourceKindDocument, ID: "private-document"},
	} {
		if err := checker.CheckResource(editorCtx, ref, OperationRun); !errors.Is(err, ErrPermissionDenied) {
			t.Fatalf("downgraded creator %v: got %v, want denied", ref, err)
		}
	}
	if err := db.Model(&entity.UserTenant{}).Where("id = ?", "editor").Update("status", entity.TenantMembershipStatusRemoved).Error; err != nil {
		t.Fatal(err)
	}
	for _, ref := range []ResourceRef{
		{Kind: ResourceKindDataset, ID: "shared"},
		{Kind: ResourceKindDataset, ID: "private"},
		{Kind: ResourceKindDocument, ID: "shared-document"},
		{Kind: ResourceKindDocument, ID: "private-document"},
	} {
		if err := checker.CheckResource(editorCtx, ref, OperationRead); !errors.Is(err, ErrPermissionDenied) {
			t.Fatalf("removed creator %v: got %v, want denied", ref, err)
		}
	}
}
