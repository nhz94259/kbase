// Package collaboration maintains KBase's existing Yjs protocol and shared presence.
package collaboration

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/reearth/ygo/crdt"
	"ragflow/app/kbase/core"
	"ragflow/app/kbase/documents"
	"ragflow/app/kbase/ingestion"
)

const protocol = "k-collaboration"
const maxBytes = 16 * 1024 * 1024
const route = "/api/v1/knowledge-workspace/teams/{team_id}/libraries/{library_id}/documents/{document_id}/collaboration"

type Service struct {
	App       *core.App
	Documents *documents.Service
}
type peer struct {
	ID, Hash, Team, Library, Doc string
	User                         core.User
	Selection                    map[string]string
	Cursor                       int64
	Revision                     int64
}

func (s *Service) Register(mux *http.ServeMux) { mux.HandleFunc("GET "+route, s.connect) }

func authorize(ctx context.Context, tx pgx.Tx, p *peer) (core.User, core.Row, error) {
	row, err := core.One(ctx, tx, `SELECT u.id,u.account,u.nickname FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2`, p.Hash, core.Now())
	if err != nil {
		return core.User{}, nil, err
	}
	if row == nil {
		return core.User{}, nil, core.Fail(401, "登录已过期")
	}
	u := core.User{ID: row["id"].(string), Account: row["account"].(string), Nickname: row["nickname"].(string)}
	if _, err = core.RequireLibrary(ctx, tx, u.ID, p.Team, p.Library, "owner", "admin", "normal"); err != nil {
		return u, nil, err
	}
	doc, err := core.One(ctx, tx, "SELECT * FROM documents WHERE library_id=$1 AND id=$2", p.Library, p.Doc)
	if err != nil {
		return u, nil, err
	}
	if doc == nil {
		return u, nil, core.Fail(404, "文档不存在")
	}
	if !documents.Editable(doc) {
		return u, nil, core.Fail(400, "此文件格式或大小不支持协同写作")
	}
	return u, doc, nil
}
func (s *Service) load(ctx context.Context, tx pgx.Tx, row core.Row) (*crdt.Doc, error) {
	d := crdt.New()
	stored, err := core.One(ctx, tx, "SELECT state FROM document_collaboration WHERE document_id=$1", row["id"])
	if err != nil {
		return nil, err
	}
	if stored != nil {
		return d, crdt.ApplyUpdateV1(d, stored["state"].([]byte), nil)
	}
	published, err := s.Documents.Published(row)
	if err != nil {
		return nil, err
	}
	d.GetText("title")
	d.GetText("body")
	d.Transact(func(t *crdt.Transaction) {
		t.GetText("title").Insert(t, 0, published["title"].(string), nil)
		t.GetText("body").Insert(t, 0, published["content"].(string), nil)
	})
	_, err = tx.Exec(ctx, "INSERT INTO document_collaboration(document_id,state,updated_at) VALUES($1,$2,$3)", row["id"], d.EncodeStateAsUpdate(), core.Now())
	return d, err
}
func revision(row core.Row) int64 {
	switch x := row["revision"].(type) {
	case int32:
		return int64(x)
	case int64:
		return x
	}
	return 0
}
func encoded(data []byte) string { return base64.StdEncoding.EncodeToString(data) }
func presence(ctx context.Context, tx pgx.Tx, doc string) (core.Row, error) {
	rows, err := core.Rows(ctx, tx, "SELECT peer_id,user_id,name,selection FROM collaboration_presence WHERE document_id=$1 AND expires_at>$2 ORDER BY peer_id", doc, ingestion.Epoch())
	if err != nil {
		return nil, err
	}
	members := []core.Row{}
	selections := []core.Row{}
	seen := map[string]bool{}
	for _, row := range rows {
		uid := row["user_id"].(string)
		if !seen[uid] {
			members = append(members, core.Row{"id": uid, "name": row["name"]})
			seen[uid] = true
		}
		if selection, ok := row["selection"].(string); ok && selection != "" {
			var m core.Row
			if json.Unmarshal([]byte(selection), &m) == nil {
				m["peerId"] = row["peer_id"]
				m["userId"] = uid
				m["name"] = row["name"]
				selections = append(selections, m)
			}
		}
	}
	return core.Row{"type": "presence", "members": members, "selections": selections}, nil
}
func (s *Service) join(ctx context.Context, p *peer) (core.Row, core.Row, error) {
	var state, people core.Row
	err := s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		u, row, err := authorize(ctx, tx, p)
		if err != nil {
			return err
		}
		p.User = u
		p.Revision = revision(row)
		d, err := s.load(ctx, tx, row)
		if err != nil {
			return err
		}
		if err = tx.QueryRow(ctx, "SELECT COALESCE(MAX(id),0) FROM collaboration_events WHERE document_id=$1", p.Doc).Scan(&p.Cursor); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, "INSERT INTO collaboration_presence(document_id,peer_id,user_id,name,expires_at,last_event_id) VALUES($1,$2,$3,$4,$5,$6)", p.Doc, p.ID, u.ID, u.Nickname, ingestion.Epoch()+15, p.Cursor)
		if err != nil {
			return err
		}
		published, err := s.Documents.Published(row)
		if err != nil {
			return err
		}
		state = core.Row{"type": "state", "update": encoded(d.EncodeStateAsUpdate()), "vector": encoded(crdt.EncodeStateVectorV1(d)), "published": published, "peerId": p.ID}
		people, err = presence(ctx, tx, p.Doc)
		return err
	})
	return state, people, err
}
func requireLease(ctx context.Context, tx pgx.Tx, p *peer) error {
	row, err := core.One(ctx, tx, "SELECT 1 FROM collaboration_presence WHERE peer_id=$1 AND document_id=$2 AND expires_at>$3", p.ID, p.Doc, ingestion.Epoch())
	if err != nil {
		return err
	}
	if row == nil {
		return core.Fail(409, "协同连接已过期")
	}
	return nil
}

func (s *Service) apply(ctx context.Context, p *peer, update []byte) (string, error) {
	var vector string
	err := s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		_, row, err := authorize(ctx, tx, p)
		if err != nil {
			return err
		}
		if err := requireLease(ctx, tx, p); err != nil {
			return err
		}
		d, err := s.load(ctx, tx, row)
		if err != nil {
			return err
		}
		if err = crdt.ApplyUpdateV1(d, update, nil); err != nil {
			return core.Fail(400, "无法解析协同更新")
		}
		title, body := d.GetText("title").ToString(), d.GetText("body").ToString()
		published, err := s.Documents.Published(row)
		if err != nil {
			return err
		}
		if row["authored"] == int32(0) && title != published["title"] {
			return core.Fail(400, "导入文件名称不可在正文编辑器中修改")
		}
		state := d.EncodeStateAsUpdate()
		if utf8.RuneCountInString(title) > 255 || utf8.RuneCountInString(body) > 1000000 || len(state) > maxBytes {
			return core.Fail(400, "文档超出协同编辑大小限制")
		}
		vector = encoded(crdt.EncodeStateVectorV1(d))
		if _, err = tx.Exec(ctx, "UPDATE document_collaboration SET state=$1,updated_at=$2 WHERE document_id=$3", state, core.Now(), p.Doc); err != nil {
			return err
		}
		data, _ := json.Marshal(core.Row{"type": "update", "update": encoded(update), "vector": vector})
		_, err = tx.Exec(ctx, "INSERT INTO collaboration_events(document_id,peer_id,data,created_at) VALUES($1,$2,$3,$4)", p.Doc, p.ID, string(data), ingestion.Epoch())
		return err
	})
	return vector, err
}
func (s *Service) publish(ctx context.Context, p *peer) (core.Row, error) {
	var title, body string
	var rev int64
	var previous core.Row
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		_, row, err := authorize(ctx, tx, p)
		if err != nil {
			return err
		}
		if err := requireLease(ctx, tx, p); err != nil {
			return err
		}
		d, err := s.load(ctx, tx, row)
		if err != nil {
			return err
		}
		title, body = strings.TrimSpace(d.GetText("title").ToString()), d.GetText("body").ToString()
		rev = revision(row)
		previous, err = s.Documents.Published(row)
		return err
	})
	if err != nil {
		return nil, err
	}
	if title == "" {
		return nil, core.Fail(400, "文档标题不能为空")
	}
	if title != previous["title"] || body != previous["content"] {
		result, err := s.Documents.SaveRevision(ctx, p.User.ID, p.Team, p.Library, p.Doc, title, body, rev, true)
		if err != nil {
			return nil, err
		}
		rev = revision(result)
	}
	p.Revision = rev
	return core.Row{"title": title, "content": body, "revision": rev}, nil
}
func (s *Service) poll(ctx context.Context, p *peer) ([]core.Row, core.Row, core.Row, error) {
	var events []core.Row
	var people, published core.Row
	err := s.App.Tx(ctx, false, func(tx pgx.Tx) error {
		_, row, err := authorize(ctx, tx, p)
		if err != nil {
			return err
		}
		lease, err := core.One(ctx, tx, "SELECT 1 FROM collaboration_presence WHERE peer_id=$1 AND expires_at>$2", p.ID, ingestion.Epoch())
		if err != nil {
			return err
		}
		if lease == nil {
			return core.Fail(409, "协同连接已过期")
		}
		events, err = core.Rows(ctx, tx, "SELECT id,peer_id,data FROM collaboration_events WHERE document_id=$1 AND id>$2 ORDER BY id LIMIT 100", p.Doc, p.Cursor)
		if err != nil {
			return err
		}
		people, err = presence(ctx, tx, p.Doc)
		if err != nil {
			return err
		}
		if revision(row) != p.Revision {
			published, err = s.Documents.Published(row)
		}
		return err
	})
	return events, people, published, err
}
func prune(ctx context.Context, tx pgx.Tx, doc string) error {
	if _, err := tx.Exec(ctx, "DELETE FROM collaboration_presence WHERE document_id=$1 AND expires_at<=$2", doc, ingestion.Epoch()); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM collaboration_events WHERE document_id=$1 AND id<=COALESCE((SELECT MIN(last_event_id) FROM collaboration_presence WHERE document_id=$1),(SELECT COALESCE(MAX(id),0) FROM collaboration_events WHERE document_id=$1))`, doc)
	return err
}
func (s *Service) heartbeat(ctx context.Context, p *peer) error {
	return s.App.Tx(ctx, true, func(tx pgx.Tx) error {
		if _, _, err := authorize(ctx, tx, p); err != nil {
			return err
		}
		var selection any
		if p.Selection != nil {
			data, _ := json.Marshal(p.Selection)
			selection = string(data)
		}
		now := ingestion.Epoch()
		result, err := tx.Exec(ctx, "UPDATE collaboration_presence SET selection=$1,expires_at=$2,last_event_id=$3 WHERE peer_id=$4 AND expires_at>$5", selection, now+15, p.Cursor, p.ID, now)
		if err != nil {
			return err
		}
		if result.RowsAffected() != 1 {
			return core.Fail(409, "协同连接已过期")
		}
		return prune(ctx, tx, p.Doc)
	})
}

type message struct {
	Type      string
	ID        any
	Update    string
	Selection map[string]string
}

func (s *Service) connect(w http.ResponseWriter, r *http.Request) {
	token := ""
	protocolOffered := false
	for _, value := range websocket.Subprotocols(r) {
		if value == protocol {
			protocolOffered = true
		}
		if strings.HasPrefix(value, "token.") {
			token = strings.TrimPrefix(value, "token.")
		}
	}
	if token == "" || !protocolOffered {
		http.Error(w, "unauthorized", 401)
		return
	}
	p := &peer{ID: core.ID(), Hash: core.Hash(token), Team: r.PathValue("team_id"), Library: r.PathValue("library_id"), Doc: r.PathValue("document_id")}
	ctx := r.Context()
	if err := s.App.Tx(ctx, false, func(tx pgx.Tx) error { _, _, err := authorize(ctx, tx, p); return err }); err != nil {
		http.Error(w, "forbidden", 403)
		return
	}
	upgrader := websocket.Upgrader{Subprotocols: []string{protocol}}
	socket, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer socket.Close()
	socket.SetReadLimit(maxBytes*4/3 + 1024)
	send := func(value any) error {
		socket.SetWriteDeadline(time.Now().Add(3 * time.Second))
		return socket.WriteJSON(value)
	}
	state, people, err := s.join(ctx, p)
	if err != nil {
		return
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = s.App.Tx(cleanup, true, func(tx pgx.Tx) error {
			if _, err := tx.Exec(cleanup, "DELETE FROM collaboration_presence WHERE peer_id=$1", p.ID); err != nil {
				return err
			}
			return prune(cleanup, tx, p.Doc)
		})
	}()
	if send(state) != nil || send(people) != nil {
		return
	}
	lastPresence, _ := json.Marshal(people)
	messages := make(chan message, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			var m message
			if err := socket.ReadJSON(&m); err != nil {
				return
			}
			select {
			case messages <- m:
			case <-ctx.Done():
				return
			}
		}
	}()
	ticker := time.NewTicker(120 * time.Millisecond)
	defer ticker.Stop()
	lastHeartbeat := time.Now()
	for {
		select {
		case <-done:
			return
		case <-ctx.Done():
			return
		case m := <-messages:
			var err error
			switch m.Type {
			case "update":
				var data []byte
				data, err = base64.StdEncoding.DecodeString(m.Update)
				if err != nil || len(data) > maxBytes {
					err = core.Fail(400, "协同更新格式无效或过大")
				} else {
					var vector string
					vector, err = s.apply(ctx, p, data)
					if err == nil && send(core.Row{"type": "ack", "id": m.ID, "vector": vector}) != nil {
						return
					}
				}
			case "publish":
				var published core.Row
				published, err = s.publish(ctx, p)
				if err == nil {
					if send(core.Row{"type": "published", "published": published}) != nil || send(core.Row{"type": "saved", "id": m.ID, "published": published}) != nil {
						return
					}
				}
			case "selection":
				valid := m.Selection == nil || len(m.Selection) == 2
				for _, key := range []string{"anchor", "focus"} {
					if m.Selection != nil {
						value := m.Selection[key]
						decoded, e := base64.StdEncoding.DecodeString(value)
						if len(value) > 256 || len(decoded) == 0 || e != nil {
							valid = false
						}
					}
				}
				if valid {
					p.Selection = m.Selection
					err = s.heartbeat(ctx, p)
					lastHeartbeat = time.Now()
				} else {
					err = core.Fail(400, "无效协同消息")
				}
			default:
				err = core.Fail(400, "未知协同操作")
			}
			if err != nil {
				var api *core.Error
				status := 500
				value := "协同操作失败"
				if errors.As(err, &api) {
					status = api.Status
					value = api.Message
				}
				if send(core.Row{"type": "error", "id": m.ID, "message": value, "status": status}) != nil {
					return
				}
				if status == 401 || status == 403 {
					return
				}
			}
		case <-ticker.C:
			events, people, published, err := s.poll(ctx, p)
			if err != nil {
				return
			}
			for _, event := range events {
				if event["peer_id"] != p.ID {
					if send(json.RawMessage(event["data"].(string))) != nil {
						return
					}
				}
				p.Cursor = event["id"].(int64)
			}
			if published != nil {
				p.Revision = revision(published)
				if send(core.Row{"type": "published", "published": published}) != nil {
					return
				}
			}
			raw, _ := json.Marshal(people)
			if string(raw) != string(lastPresence) {
				if send(people) != nil {
					return
				}
				lastPresence = raw
			}
			if len(events) > 0 || time.Since(lastHeartbeat) > 4*time.Second {
				if s.heartbeat(ctx, p) != nil {
					return
				}
				lastHeartbeat = time.Now()
			}
		}
	}
}
