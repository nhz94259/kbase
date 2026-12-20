package compile

import (
	"testing"

	"ragflow/backend/kbase/core"
)

func TestAggregateLibrary(t *testing.T) {
	rows := []core.Row{
		{"document_id": "a", "name": "退货", "parent_path": "售后", "indexed": true, "artifact_id": "tree-a", "kind": "tree", "payload": `{"Products":[{"Content":"局部摘要","Meta":{"kind":"summary"}},{"Content":"完整摘要","Meta":{"kind":"root"}},{"Content":"{\"name\":\"七天退货\",\"evidence\":[{\"chunk_id\":\"chunk-a\",\"quote\":\"七天退货\",\"start\":0,\"end\":12}]}","Meta":{"kind":"claim"}}]}`},
		{"document_id": "a", "name": "退货", "parent_path": "售后", "indexed": true, "artifact_id": "graph-a", "kind": "graph", "payload": `{"Products":[{"Meta":{"kind":"entity","name":"京东","entity_type":"org","source_chunk_ids":["chunk-a"]}},{"Meta":{"kind":"entity","name":"退货","entity_type":"product"}},{"Content":"{\"description\":\"退货规则\",\"relation_label\":\"适用\"}","Meta":{"kind":"relation","from":"京东","to":"退货","relation_type":"other"}},{"Content":"{}","Meta":{"kind":"relation","from":"京东","to":"不存在","relation_type":"other"}}]}`},
		{"document_id": "b", "name": "换货", "parent_path": "售后", "indexed": true, "artifact_id": "graph-b", "kind": "graph", "payload": `{"Products":[{"Meta":{"kind":"entity","name":" 京东 ","entity_type":"org","source_chunk_ids":["chunk-b"]}},{"Meta":{"kind":"entity","name":"退货","entity_type":"product"}},{"Meta":{"kind":"entity","name":"京东","entity_type":"product"}},{"Content":"{\"description\":\"换货规则\",\"relation_label\":\"适用\"}","Meta":{"kind":"relation","from":"退货","to":"京东","relation_type":"other"}}]}`},
		{"document_id": "c", "name": "退款", "parent_path": "售后", "indexed": false, "artifact_id": nil},
	}
	result, err := aggregateLibrary(rows)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Documents) != 3 || result.IndexedDocuments != 2 || result.TreeDocuments != 1 || result.GraphDocuments != 2 {
		t.Fatalf("incorrect document coverage: %+v", result)
	}
	if result.Claims != 1 || result.EvidenceClaims != 1 || result.Documents[0].Tree.Summary != "完整摘要" || result.Documents[0].Tree.Claims[0].Evidence[0].ChunkID != "chunk-a" {
		t.Fatalf("incorrect tree or evidence: %+v", result.Documents[0].Tree)
	}
	if len(result.Graph.Entities) != 3 || len(result.Graph.Relations) != 1 || result.Graph.SkippedRelations != 2 {
		t.Fatalf("incorrect graph deduplication or links: %+v", result.Graph)
	}
	if len(result.Graph.Entities[0].Sources) != 2 || result.Graph.Entities[0].Sources[1].DocumentID != "b" || result.Graph.Relations[0].Type != "适用" {
		t.Fatalf("missing graph provenance: %+v", result.Graph)
	}
}

func TestAggregateLibrarySharedRelationship(t *testing.T) {
	const payload = `{"Products":[{"Meta":{"kind":"entity","name":"京东","entity_type":"org"}},{"Meta":{"kind":"entity","name":"会员","entity_type":"product"}},{"Content":"{\"description\":\"会员权益\",\"relation_label\":\"提供\"}","Meta":{"kind":"relation","from":"京东","to":"会员","relation_type":"other"}}]}`
	rows := []core.Row{
		{"document_id": "a", "name": "文档一", "parent_path": "", "indexed": true, "artifact_id": "graph-a", "kind": "graph", "payload": payload},
		{"document_id": "b", "name": "文档二", "parent_path": "", "indexed": true, "artifact_id": "graph-b", "kind": "graph", "payload": payload},
	}
	result, err := aggregateLibrary(rows)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Graph.Entities) != 2 || len(result.Graph.Relations) != 1 {
		t.Fatalf("failed to merge equivalent graph products: %+v", result.Graph)
	}
	relation := result.Graph.Relations[0]
	if len(relation.Sources) != 2 || relation.Sources[0].DocumentID != "a" || relation.Sources[1].DocumentID != "b" {
		t.Fatalf("failed to retain both sources: %+v", relation)
	}
}
