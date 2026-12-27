package panel

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5"
)

// Group by the full portable configuration, including name and backend roles.
// The enabled flag, revision and runtime state belong to each node.
func assignmentKey(spec RouteSpec) string {
	spec.Enabled = false
	spec.ExpectedVersion = nil
	normalizeRouteSpecDefaults(&spec)
	spec.ShaperMode = storedShaperMode(spec.ShaperMode)
	raw, _ := json.Marshal(canonicalRouteSpec(spec))
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// A node can have several identical copies. Prefer an active one regardless
// of sort order, then the first usable draft. Never revive a pending deletion.
func existingAssignment(routes []Route, key string) (*Route, error) {
	var draft *Route
	pending := false
	for i := range routes {
		route := &routes[i]
		if assignmentKey(routeAsSpec(*route, false)) != key {
			continue
		}
		if route.DeletePending {
			pending = true
		} else if route.Enabled {
			return route, nil
		} else if draft == nil {
			draft = route
		}
	}
	if draft == nil && pending {
		return nil, ErrRouteVersionConflict
	}
	return draft, nil
}

type assignmentRow struct {
	Key           string   `json:"key"`
	ID            string   `json:"id"`
	NodeID        string   `json:"node_id"`
	Name          string   `json:"name"`
	ListenerIP    string   `json:"listener_ip"`
	ListenerPort  int      `json:"listener_port"`
	SNIs          []string `json:"snis"`
	Version       int64    `json:"version"`
	Enabled       bool     `json:"enabled"`
	DeletePending bool     `json:"delete_pending"`
}

func (s *PGStore) listAssignments(ctx context.Context) ([]assignmentRow, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx, `SELECT `+routeListColumns+` FROM routes r ORDER BY r.name,r.node_id,r.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var routes []Route
	for rows.Next() {
		route, err := scanRoute(rows)
		if err != nil {
			return nil, err
		}
		routes = append(routes, route)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	routes, err = loadRouteChildrenTx(ctx, tx, routes)
	if err != nil {
		return nil, err
	}
	result := make([]assignmentRow, 0, len(routes))
	for _, r := range routes {
		result = append(result, assignmentRow{
			Key: assignmentKey(routeAsSpec(r, false)), ID: r.ID, NodeID: r.NodeID, Name: r.Name,
			ListenerIP: r.ListenerIP, ListenerPort: r.ListenerPort, SNIs: r.SNIs,
			Version: r.Version, Enabled: r.Enabled, DeletePending: r.DeletePending,
		})
	}
	return result, tx.Commit(ctx)
}

type routeAssignmentStore interface {
	listAssignments(context.Context) ([]assignmentRow, error)
	assignRoute(context.Context, string, string, string, int64, bool) (Route, error)
}

func (s *PGStore) assignRoute(ctx context.Context, nodeID, routeID, targetID string, version int64, enable bool) (Route, error) {
	source, err := s.GetRoute(ctx, nodeID, routeID)
	if err != nil {
		return Route{}, err
	}
	if source.Version != version || source.DeletePending {
		return Route{}, ErrRouteVersionConflict
	}
	return s.createRoute(ctx, targetID, routeAsSpec(source, enable), true)
}

func (a *API) routeAssignmentCatalog(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		methodNotAllowed(w, "GET")
		return
	}
	store, ok := a.store.(routeAssignmentStore)
	if !ok {
		writeError(w, 501, "unsupported", "route assignments unavailable")
		return
	}
	rows, err := store.listAssignments(r.Context())
	respondStore(w, rows, err, 200)
}

func (a *API) assignRoute(w http.ResponseWriter, r *http.Request, nodeID, routeID, targetID string) {
	if r.Method != http.MethodPut {
		methodNotAllowed(w, "PUT")
		return
	}
	var in struct {
		ExpectedVersion int64 `json:"expected_version"`
		Enable          bool  `json:"enable"`
	}
	if !decode(w, r, &in) {
		return
	}
	store, ok := a.store.(routeAssignmentStore)
	if !ok {
		writeError(w, 501, "unsupported", "route assignments unavailable")
		return
	}
	assigned, err := store.assignRoute(r.Context(), nodeID, routeID, targetID, in.ExpectedVersion, in.Enable)
	respondStore(w, assigned, err, 200)
}
