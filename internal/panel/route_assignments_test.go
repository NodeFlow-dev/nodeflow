package panel

import (
	"context"
	"encoding/json"
	"fmt"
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
	_, err = store.assignRoute(ctx, source.ID, route.ID, target.ID, route.Version+1, false)
	require.ErrorIs(t, err, ErrRouteVersionConflict)
	done := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, err := store.assignRoute(ctx, source.ID, route.ID, target.ID, route.Version, false)
			done <- err
		}()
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
	response = request(t, h, "PUT", path, `{"expected_version":1,"enable":true}`, testAdminToken)
	require.Equal(t, 200, response.Code, response.Body.String())
	var active Route
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &active))
	require.True(t, active.Enabled)
	require.Equal(t, routes[0].ID, active.ID)
	require.NotNil(t, active.DesiredRevision)

	// Apply to a free listener and to a conflicting listener in one batch.
	templateResponse := request(t, h, "POST", "/api/v1/route-templates", fmt.Sprintf(`{"name":"shared","source_node_id":%q,"source_route_id":%q}`, source.ID, route.ID), testAdminToken)
	require.Equal(t, 201, templateResponse.Code, templateResponse.Body.String())
	var template RouteTemplate
	require.NoError(t, json.Unmarshal(templateResponse.Body.Bytes(), &template))
	defer store.DeleteRouteTemplate(ctx, template.ID, template.Version)
	applied := request(t, h, "POST", "/api/v1/route-templates/"+template.ID+"/apply", fmt.Sprintf(`{"node_ids":[%q,%q],"expected_version":1,"enable":true}`, source.ID, target.ID), testAdminToken)
	require.Equal(t, 200, applied.Code, applied.Body.String())
	var results []routeCopyResult
	require.NoError(t, json.Unmarshal(applied.Body.Bytes(), &results))
	require.Len(t, results, 2)
	require.NotNil(t, results[0].Route, results[0].Error)
	require.True(t, results[0].Route.Enabled)
	require.NotNil(t, results[0].Route.DesiredRevision)
	require.NotEmpty(t, results[1].Error)
	routes, err = store.ListRoutes(ctx, target.ID)
	require.NoError(t, err)
	require.Len(t, routes, 1, "failed activation must roll back creation")

}

func TestExistingAssignmentPrefersActiveThenDraft(t *testing.T) {
	routes := []Route{
		{ID: "deleting", DeletePending: true, Enabled: true},
		{ID: "draft"},
		{ID: "active", Enabled: true},
	}
	key := assignmentKey(routeAsSpec(routes[0], false))
	got, err := existingAssignment(routes, key)
	require.NoError(t, err)
	require.Same(t, &routes[2], got)
	got, err = existingAssignment(routes[:2], key)
	require.NoError(t, err)
	require.Same(t, &routes[1], got)
	_, err = existingAssignment(routes[:1], key)
	require.ErrorIs(t, err, ErrRouteVersionConflict)
	got, err = existingAssignment(routes, "other")
	require.NoError(t, err)
	require.Nil(t, got)
}

func TestRouteCopySourceVersion(t *testing.T) {
	spec, err := validatePayload(t, `{"name":"shared","match_mode":"sni","snis":["shared.example"],"target_host":"192.0.2.10","target_port":443}`)
	require.NoError(t, err)
	route := specToRoute(spec)
	route.Version = 3
	s := &fakeStore{routes: []Route{route}}
	h := NewHandler(s, Config{AdminToken: testAdminToken})
	path := "/api/v1/nodes/" + testNodeID + "/routes/" + testRouteID + "/copy"
	for _, tc := range []struct {
		fields   string
		deleting bool
		want     int
	}{
		{`"enable":true`, false, 409},
		{`"enable":true,"expected_version":2`, false, 409},
		{`"expected_version":2`, false, 409},
		{`"enable":true,"expected_version":3`, true, 409},
		{`"enable":true,"expected_version":3`, false, 200},
	} {
		s.routes[0].DeletePending = tc.deleting
		body := fmt.Sprintf(`{"node_ids":[%q],%s}`, testNodeID, tc.fields)
		w := request(t, h, "POST", path, body, testAdminToken)
		require.Equal(t, tc.want, w.Code, w.Body.String())
		if tc.want == 409 {
			require.Empty(t, s.createdRouteFor)
		} else {
			require.Equal(t, testNodeID, s.createdRouteFor)
		}
	}
}
