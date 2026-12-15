package panel

import (
	"context"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/require"
)

func TestAssignmentKey(t *testing.T) {
	spec := RouteSpec{Name: "edge", TargetHost: "192.0.2.1"}
	key := assignmentKey(spec)
	spec.Enabled = true
	spec.SNIs = []string{}
	require.Equal(t, key, assignmentKey(spec))
	spec.TargetHost = "192.0.2.2"
	require.NotEqual(t, key, assignmentKey(spec))
}

func TestPGConcurrentRouteAssignments(t *testing.T) {
	url := os.Getenv("NODEFLOW_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("NODEFLOW_TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	require.NoError(t, err)
	defer pool.Close()
	store := NewPGStore(pool)
	source, err := store.CreateNode(ctx, "assignment-source", "198.18.11.1", nil)
	require.NoError(t, err)
	defer store.DeleteNode(ctx, source.ID)
	target, err := store.CreateNode(ctx, "assignment-target", "198.18.11.2", nil)
	require.NoError(t, err)
	defer store.DeleteNode(ctx, target.ID)
	spec, err := validatePayload(t, `{"name":"shared","match_mode":"sni","snis":["shared.example"],"target_host":"192.0.2.10","target_port":443}`)
	require.NoError(t, err)
	route, err := store.CreateRoute(ctx, source.ID, spec)
	require.NoError(t, err)
	_, err = store.assignRoute(ctx, source.ID, route.ID, target.ID, route.Version+1)
	require.ErrorIs(t, err, ErrRouteVersionConflict)
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { _, err := store.assignRoute(ctx, source.ID, route.ID, target.ID, route.Version); done <- err }()
	}
	for i := 0; i < 2; i++ {
		require.NoError(t, <-done)
	}
	routes, err := store.ListRoutes(ctx, target.ID)
	require.NoError(t, err)
	require.Len(t, routes, 1)
	require.False(t, routes[0].Enabled)
	h := NewHandler(store, Config{AdminToken: testAdminToken})
	path := "/api/v1/nodes/" + source.ID + "/routes/" + route.ID + "/assignments/" + target.ID
	require.Equal(t, 401, request(t, h, "PUT", path, `{"expected_version":1}`, "").Code)
	require.Equal(t, 409, request(t, h, "PUT", path, `{"expected_version":2}`, testAdminToken).Code)
	response := request(t, h, "PUT", path, `{"expected_version":1}`, testAdminToken)
	require.Equal(t, 200, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), routes[0].ID)
	require.Equal(t, 200, request(t, h, "GET", "/api/v1/route-assignments", "", testAdminToken).Code)
	catalog, err := store.listAssignments(ctx)
	require.NoError(t, err)
	var members []string
	for _, row := range catalog {
		if row.Key == assignmentKey(routeAsSpec(route, false)) {
			members = append(members, row.NodeID)
		}
	}
	require.ElementsMatch(t, []string{source.ID, target.ID}, members)
}
