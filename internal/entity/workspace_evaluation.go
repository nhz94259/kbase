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

package entity

import "time"

// WorkspaceEvaluation records one server-generated retrieval run and its immutable result snapshot.
type WorkspaceEvaluation struct {
	ID         string                       `gorm:"column:id;primaryKey;size:32" json:"id"`
	UserID     string                       `gorm:"column:user_id;size:32;not null;index:idx_workspace_evaluation_history,priority:1" json:"-"`
	TeamID     string                       `gorm:"column:team_id;size:32;not null;index:idx_workspace_evaluation_history,priority:2" json:"team_id"`
	TeamName   string                       `gorm:"column:team_name;size:128;not null" json:"team_name"`
	DatasetIDs []string                     `gorm:"column:dataset_ids;type:longtext;serializer:json;not null" json:"-"`
	Libraries  []WorkspaceEvaluationLibrary `gorm:"column:libraries;type:longtext;serializer:json;not null" json:"libraries"`
	Query      string                       `gorm:"column:query;type:text;not null" json:"query"`
	Results    []WorkspaceEvaluationResult  `gorm:"column:results;type:longtext;serializer:json;not null" json:"results"`
	Saved      bool                         `gorm:"column:saved;not null;default:false;index:idx_workspace_evaluation_history,priority:3" json:"saved"`
	CreatedAt  time.Time                    `gorm:"column:created_at;not null;autoCreateTime;index:idx_workspace_evaluation_history,priority:4" json:"created_at"`
}

func (WorkspaceEvaluation) TableName() string { return "workspace_evaluation" }

type WorkspaceEvaluationLibrary struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type WorkspaceEvaluationResult struct {
	ID           string          `json:"id"`
	DocumentID   string          `json:"document_id"`
	DocumentName string          `json:"document_name"`
	LibraryID    string          `json:"library_id"`
	LibraryName  string          `json:"library_name"`
	Snippet      string          `json:"snippet"`
	Score        float64         `json:"score"`
	Page         int             `json:"page,omitempty"`
	Image        string          `json:"image,omitempty"`
	ImageID      string          `json:"image_id,omitempty"`
	ImageRefs    []ChunkImageRef `json:"image_refs,omitempty"`
	Positions    [][]float64     `json:"positions,omitempty"`
}
