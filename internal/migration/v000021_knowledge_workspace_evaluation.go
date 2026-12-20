package migration

import (
	"context"
	"time"

	"gorm.io/gorm"
)

func init() {
	register("Create knowledge workspace evaluation history", createWorkspaceEvaluationTable)
}

// workspaceEvaluationRow freezes the table definition at migration 21.
type workspaceEvaluationRow struct {
	ID         string    `gorm:"column:id;primaryKey;size:32"`
	UserID     string    `gorm:"column:user_id;size:32;not null;index:idx_workspace_evaluation_history,priority:1"`
	TeamID     string    `gorm:"column:team_id;size:32;not null;index:idx_workspace_evaluation_history,priority:2"`
	TeamName   string    `gorm:"column:team_name;size:128;not null"`
	DatasetIDs string    `gorm:"column:dataset_ids;type:longtext;not null"`
	Libraries  string    `gorm:"column:libraries;type:longtext;not null"`
	Query      string    `gorm:"column:query;type:text;not null"`
	Results    string    `gorm:"column:results;type:longtext;not null"`
	Saved      bool      `gorm:"column:saved;not null;default:false;index:idx_workspace_evaluation_history,priority:3"`
	CreatedAt  time.Time `gorm:"column:created_at;not null;index:idx_workspace_evaluation_history,priority:4"`
}

func (workspaceEvaluationRow) TableName() string { return "workspace_evaluation" }

func createWorkspaceEvaluationTable(ctx context.Context, db *gorm.DB) error {
	migrator := db.WithContext(ctx).Migrator()
	row := &workspaceEvaluationRow{}
	if !migrator.HasTable(row) {
		if err := migrator.CreateTable(row); err != nil {
			return err
		}
	}
	const historyIndex = "idx_workspace_evaluation_history"
	if !migrator.HasIndex(row, historyIndex) {
		return migrator.CreateIndex(row, historyIndex)
	}
	return nil
}
