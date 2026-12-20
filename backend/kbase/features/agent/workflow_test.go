package agent

import (
	"context"
	"testing"
)

func TestNativeGraphWorkflowBranch(t *testing.T) {
	w := Workflow{Name: "branch", DatasetIDs: []string{"library"}, Nodes: []Node{{ID: "start", Kind: "start"}, {ID: "condition", Kind: "condition"}, {ID: "hit", Kind: "output"}, {ID: "empty", Kind: "output"}}, Edges: []Edge{{Source: "start", Target: "condition"}, {Source: "condition", Target: "hit", Branch: "hit"}, {Source: "condition", Target: "empty", Branch: "empty"}}}
	state, err := (&Service{}).executeWorkflow(context.Background(), "user", "team", "question", w)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Steps) != 3 || state.Steps[2].NodeID != "empty" || state.Answer == "" {
		t.Fatalf("unexpected branch state %+v", state)
	}
	w.Edges[2].Target = "start"
	if err = w.validate(); err == nil {
		t.Fatal("accepted a cycle")
	}
}
