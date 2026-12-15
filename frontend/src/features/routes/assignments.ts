import { api } from '../../lib/api';
import type { RouteRecord } from '../../lib/contracts';
import { randomUUID } from '../../lib/uuid';
import { routePayload, routeToDraft } from './model';

export type Assignment = Pick<RouteRecord, 'id' | 'node_id' | 'name' | 'listener_ip' | 'listener_port' | 'snis' | 'enabled' | 'version' | 'delete_pending'> & { key: string };

const demoKey = (route: RouteRecord) => JSON.stringify(routePayload(routeToDraft(route), false));

export async function listAssignments(demo: boolean): Promise<Assignment[]> {
  if (!demo) return api('/api/v1/route-assignments');
  const { demoNodeBundles } = await import('../../fixtures/demo');
  const { createDemoDetail } = await import('../../fixtures/demo-node-detail');
  return demoNodeBundles.flatMap(({ node }) => createDemoDetail(node.id, '1h').bundle.routes.map(route => ({ ...route, key: demoKey(route) })));
}

export async function assignNode(source: Assignment, target: string, demo: boolean) {
  if (!demo) return api(`/api/v1/nodes/${source.node_id}/routes/${source.id}/assignments/${target}`, {
    method: 'PUT', body: JSON.stringify({ expected_version: source.version }),
  });
  const { upsertDemoRoute } = await import('../../fixtures/demo');
  const { createDemoDetail } = await import('../../fixtures/demo-node-detail');
  const route = createDemoDetail(source.node_id, '1h').bundle.routes.find(row => row.id === source.id);
  if (!route || createDemoDetail(target, '1h').bundle.routes.some(row => demoKey(row) === source.key)) return;
  const payload = routePayload(routeToDraft(route), false);
  upsertDemoRoute(target, { ...payload, id: randomUUID(), node_id: target, enabled: false, deployed: false, version: 1, deployment_state: 'draft' } as unknown as RouteRecord);
}

export async function removeAssignment(route: Assignment, demo: boolean) {
  if (!demo) return api(`/api/v1/nodes/${route.node_id}/routes/${route.id}?expected_version=${route.version}`, { method: 'DELETE' });
  const { deleteDemoRoute } = await import('../../fixtures/demo');
  deleteDemoRoute(route.node_id, route.id);
}
