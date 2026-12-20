package router

import (
	"github.com/gin-gonic/gin"

	"ragflow/internal/handler"
)

// registerWorkspaceEvaluationRoutes registers evaluation routes under authenticated v1.
func registerWorkspaceEvaluationRoutes(v1 *gin.RouterGroup) {
	evaluations := v1.Group("/knowledge-workspace/teams/:team_id/evaluations")
	h := handler.NewWorkspaceEvaluationHandler()
	evaluations.POST("", h.Run)
	evaluations.PATCH("/:id", h.Save)
	evaluations.GET("", h.List)
}
