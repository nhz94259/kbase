package migration

import (
	"context"

	"gorm.io/gorm"
)

func init() {
	register("Persist knowledge workspace team descriptions", addWorkspaceTeamDescription)
}

type workspaceTeamDescriptionColumn struct {
	ID          string  `gorm:"column:id;size:32;primaryKey"`
	Description *string `gorm:"column:description;type:longtext"`
}

func (workspaceTeamDescriptionColumn) TableName() string { return "tenant" }

func addWorkspaceTeamDescription(ctx context.Context, db *gorm.DB) error {
	migrator := db.WithContext(ctx).Migrator()
	model := &workspaceTeamDescriptionColumn{}
	if !migrator.HasTable(model) || migrator.HasColumn(model, "Description") {
		return nil
	}
	return migrator.AddColumn(model, "Description")
}
