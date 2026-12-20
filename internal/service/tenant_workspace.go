package service

import (
	"context"
	"errors"
	"strings"

	"ragflow/internal/common"
	"ragflow/internal/dao"
	"ragflow/internal/entity"
	"ragflow/internal/permission"
	"ragflow/internal/server"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type WorkspaceTeam struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Role        string `json:"role"`
	MemberCount int64  `json:"member_count"`
}

type WorkspaceMember struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
	Role  string `json:"role"`
}

func workspaceRoles() []string {
	return []string{string(permission.RoleOwner), string(permission.RoleAdmin), string(permission.RoleNormal), string(permission.RoleReader)}
}

// ListWorkspaceTeams returns active memberships, including each user's personal
// tenant. Invitations never grant access to the workspace.
func (s *TenantService) ListWorkspaceTeams(ctx context.Context) ([]WorkspaceTeam, error) {
	userID := permission.UserIDFromContext(ctx)
	if userID == "" {
		return nil, permission.ErrUnauthenticated
	}
	teams := make([]WorkspaceTeam, 0)
	err := dao.DB.WithContext(ctx).Table("tenant").
		Select(`tenant.id, COALESCE(tenant.name, '') AS name, COALESCE(tenant.description, '') AS description,
			user_tenant.role,
			(SELECT COUNT(*) FROM user_tenant AS members WHERE members.tenant_id = tenant.id AND members.status = ?) AS member_count`, entity.TenantMembershipStatusJoined).
		Joins("JOIN user_tenant ON user_tenant.tenant_id = tenant.id").
		Where("tenant.status = ? AND user_tenant.user_id = ? AND user_tenant.status = ? AND user_tenant.role IN ?",
			string(entity.StatusValid), userID, entity.TenantMembershipStatusJoined, workspaceRoles()).
		Order("tenant.create_time ASC, tenant.id ASC").
		Scan(&teams).Error
	return teams, err
}

// CreateWorkspaceTeam owns all metadata for a named team and initializes
// membership and its file root atomically. It does not copy private provider
// credentials from the creator's other teams.
func (s *TenantService) CreateWorkspaceTeam(ctx context.Context, name, description string) (WorkspaceTeam, error) {
	userID := permission.UserIDFromContext(ctx)
	if userID == "" {
		return WorkspaceTeam{}, permission.ErrUnauthenticated
	}
	name, description = strings.TrimSpace(name), strings.TrimSpace(description)
	if err := common.ValidateNameRunes(name, common.TenantNameLimit); err != nil {
		return WorkspaceTeam{}, common.NewCodedError(common.CodeArgumentError, err.Error())
	}
	teamID := common.GenerateToken()
	status := entity.TenantMembershipStatusJoined
	tenant := entity.Tenant{
		ID: teamID, Name: &name, Description: &description, Status: &status,
		ParserIDs: "naive:General,qa:Q&A,manual:Manual,table:Table,paper:Research Paper,book:Book,laws:Laws,presentation:Presentation,picture:Picture,one:One,audio:Audio,email:Email,tag:Tag",
	}
	member := entity.UserTenant{
		ID: common.GenerateToken(), UserID: userID, TenantID: teamID,
		InvitedBy: userID, Role: string(permission.RoleOwner), Status: &status,
	}
	// A configured built-in embedding model is local infrastructure and is
	// usable by every team. External provider references are tenant-scoped.
	if cfg := server.GetConfig(); cfg != nil {
		ref := cfg.GetDefaultEmbeddingModel().Name
		if modelName, ok := builtinEmbeddingName(ref); ok {
			member.EmbdID = modelName + "@default@Builtin"
		}
	}
	if member.EmbdID == "" && strings.Contains(common.GetEnv(common.EnvComposeProfiles), "tei-") {
		if modelName := common.GetEnv(common.EnvTEIModel); modelName != "" {
			member.EmbdID = modelName + "@default@Builtin"
		}
	}
	rootID := common.GenerateToken()
	location := ""
	root := entity.File{
		ID: rootID, ParentID: rootID, UserID: userID, TenantID: teamID,
		CreatedBy: userID, Name: "/", Type: "folder", Location: &location,
	}
	err := dao.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := dao.NewTenantDAO().Create(ctx, tx, &tenant); err != nil {
			return err
		}
		if err := tx.Create(&member).Error; err != nil {
			return err
		}
		return tx.Create(&root).Error
	})
	if err != nil {
		return WorkspaceTeam{}, err
	}
	return WorkspaceTeam{ID: teamID, Name: name, Description: description, Role: member.Role, MemberCount: 1}, nil
}

func (s *TenantService) ListWorkspaceMembers(ctx context.Context, teamID string) ([]WorkspaceMember, error) {
	if err := permission.NewDatabaseChecker(dao.DB).CheckTenant(ctx, teamID, permission.TenantMember); err != nil {
		return nil, err
	}
	members := make([]WorkspaceMember, 0)
	users := dao.DB.WithContext(ctx).Model(&entity.User{}).Select("id, nickname, email")
	err := dao.DB.WithContext(ctx).Table("user_tenant").
		Select("member_user.id AS id, member_user.nickname AS name, member_user.email, user_tenant.role").
		Joins("JOIN (?) AS member_user ON member_user.id = user_tenant.user_id", users).
		Where("user_tenant.tenant_id = ? AND user_tenant.status = ? AND user_tenant.role IN ?",
			teamID, entity.TenantMembershipStatusJoined, workspaceRoles()).
		Order("CASE WHEN user_tenant.role = 'owner' THEN 0 ELSE 1 END, user_tenant.create_time ASC, member_user.id ASC").
		Scan(&members).Error
	return members, err
}

func validWorkspaceMemberRole(role string) bool {
	switch permission.TenantRole(role) {
	case permission.RoleAdmin, permission.RoleNormal, permission.RoleReader:
		return true
	default:
		return false
	}
}

func requireWorkspaceAdmin(ctx context.Context, tx *gorm.DB, teamID string) error {
	// Serialize authorization with membership changes using the requester's
	// membership row, so a concurrent demotion takes effect on the next write.
	var requester entity.UserTenant
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("tenant_id = ? AND user_id = ? AND status = ?", teamID, permission.UserIDFromContext(ctx), entity.TenantMembershipStatusJoined).
		Take(&requester).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return permission.ErrPermissionDenied
	}
	if err != nil {
		return err
	}
	if requester.Role != string(permission.RoleOwner) && requester.Role != string(permission.RoleAdmin) {
		return permission.ErrPermissionDenied
	}
	return nil
}

// AddWorkspaceMember joins an existing RAGFlow account immediately when a
// team administrator assigns its role. The invited account keeps its identity
// and password, and receives only the named team's membership.
func (s *TenantService) AddWorkspaceMember(ctx context.Context, teamID, email, role string) (WorkspaceMember, error) {
	email = strings.TrimSpace(email)
	if email == "" || !validWorkspaceMemberRole(role) {
		return WorkspaceMember{}, common.NewCodedError(common.CodeArgumentError, "A registered email and a valid team role are required")
	}
	var user *entity.User
	err := dao.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireWorkspaceAdmin(ctx, tx, teamID); err != nil {
			return err
		}
		var err error
		user, err = dao.NewUserDAO().GetByEmail(ctx, tx, email)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return common.NewCodedError(common.CodeDataError, "No registered RAGFlow account uses this email")
		}
		if err != nil {
			return err
		}
		if user.IsSuperuser != nil && *user.IsSuperuser {
			return common.NewCodedError(common.CodeArgumentError, "System administrators cannot join teams")
		}
		status := entity.TenantMembershipStatusJoined
		var existing entity.UserTenant
		foundErr := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("tenant_id = ? AND user_id = ?", teamID, user.ID).Take(&existing).Error
		if foundErr == nil {
			if (existing.Status != nil && *existing.Status == status) || existing.Role == string(permission.RoleOwner) {
				return common.NewCodedError(common.CodeConflict, "Account is already a team member")
			}
		} else if !errors.Is(foundErr, gorm.ErrRecordNotFound) {
			return foundErr
		}
		owner, err := dao.NewUserTenantDAO().GetOwnerByTenantID(ctx, tx, teamID)
		if err != nil {
			return err
		}
		// Model references, unlike credentials, already belong to this tenant.
		// Start new memberships with the team's configured model defaults.
		member := entity.UserTenant{
			ID: common.GenerateToken(), UserID: user.ID, TenantID: teamID, Role: role,
			InvitedBy: permission.UserIDFromContext(ctx), Status: &status,
			LLMID: owner.LLMID, EmbdID: owner.EmbdID, ASRID: owner.ASRID,
			Img2TxtID: owner.Img2TxtID, RerankID: owner.RerankID, TTSID: owner.TTSID,
			OCRID: owner.OCRID,
		}
		if foundErr == nil {
			return tx.Model(&entity.UserTenant{}).Where("id = ?", existing.ID).
				Updates(map[string]interface{}{
					"role": member.Role, "status": status, "invited_by": member.InvitedBy,
					"llm_id": member.LLMID, "embd_id": member.EmbdID, "asr_id": member.ASRID,
					"img2txt_id": member.Img2TxtID, "rerank_id": member.RerankID,
					"tts_id": member.TTSID, "ocr_id": member.OCRID,
				}).Error
		}
		return tx.Create(&member).Error
	})
	if err != nil {
		return WorkspaceMember{}, err
	}
	return WorkspaceMember{ID: user.ID, Name: user.Nickname, Email: user.Email, Role: role}, nil
}

func (s *TenantService) UpdateWorkspaceMemberRole(ctx context.Context, teamID, userID, role string) error {
	if !validWorkspaceMemberRole(role) {
		return common.NewCodedError(common.CodeArgumentError, "Invalid team role")
	}
	return dao.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireWorkspaceAdmin(ctx, tx, teamID); err != nil {
			return err
		}
		var target entity.UserTenant
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("tenant_id = ? AND user_id = ? AND status = ?", teamID, userID, entity.TenantMembershipStatusJoined).
			Take(&target).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return common.NewCodedError(common.CodeNotFound, "Active team member not found")
		}
		if err != nil {
			return err
		}
		if target.Role == string(permission.RoleOwner) {
			return common.NewCodedError(common.CodeForbidden, "The team owner cannot be demoted")
		}
		return tx.Model(&entity.UserTenant{}).Where("id = ?", target.ID).Update("role", role).Error
	})
}
