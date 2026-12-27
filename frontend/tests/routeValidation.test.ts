import { test } from 'node:test';
import assert from 'node:assert/strict';
import { model } from './routeMatrix.ts';

type RouteDraft = import('../src/features/routes/model.ts').RouteDraft;

// Each value below was accepted by the editor and then rejected by the Go
// validator (internal/panel/route_validation.go) with a 400 on save.

function draft(): RouteDraft {
  const d = model.emptyRouteDraft();
  d.name = 'edge';
  d.snis = ['app.example.com'];
  d.servers = [
    { ...model.emptyServerDraft('srv1'), _key: 'a', host: '192.0.2.10', port: 443 },
    { ...model.emptyServerDraft('srv2'), _key: 'b', host: 'pool.example.com', port: 443, dnsPool: true },
  ];
  return d;
}

const errors = (d: RouteDraft) => model.validateRouteDraft(d, []).map((e) => e.message);

test('IP addresses follow Go net.ParseIP', () => {
  for (const ip of ['192.0.2.1', '0.0.0.0', '::', '::1', '2001:db8::1', '2001:DB8:0:0:0:0:0:1', '1:2:3:4:5:6:7::', '::1:2:3:4:5:6:7', 'fe80::1']) {
    assert.equal(model.isIPAddress(ip), true, ip);
  }
  // net.ParseIP: "listener_ip must be * or an IP address", "servers[0].preferred_ip must be a valid IP address", ...
  for (const ip of ['01.2.3.4', '1.2.3.04', '1:::2', '1::2::3', ':::', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7', '1::2:3:4:5:6:7:8', '12345::', '::g']) {
    assert.equal(model.isIPAddress(ip), false, ip);
  }
});

test('host names with a numeric last label are not DNS names', () => {
  // validDNSName: "servers[0] TCP entry requires a valid host and port", "hostname must be a valid DNS name".
  for (const host of ['backend.1', 'host.0x1f', 'a.b.123']) {
    assert.equal(model.isValidTargetHost(host), false, host);
    const d = draft();
    d.snis = [host];
    assert.ok(errors(d).some((m) => m.includes('SNI')), host);
  }
  for (const host of ['a.b1', 'x1.example', '0x.example', 'host.0xg', 'example.com.']) assert.equal(model.isValidTargetHost(host), true, host);
});

test('accept_proxy_from rejects forms normalizeAcceptProxyCIDR refuses', () => {
  for (const entry of ['10.0.0.0/0', '1.2.3.4/0', '2001:db8::/0', '::ffff:0:0/96', '::ffff:10.0.0.0/104', '01.0.0.0/8', 'backend.1']) {
    assert.equal(model.isValidTrustedProxyEntry(entry), false, entry);
  }
  for (const entry of ['0.0.0.0/0', '::/0', '10.0.0.0/8', '10.0.0.1/8', '2001:db8::/32', 'proxy.example.com']) {
    assert.equal(model.isValidTrustedProxyEntry(entry), true, entry);
  }
});

test('per-IP weights: the same address in two spellings is a duplicate', () => {
  // "servers[1].ip_weights[1].ip "2001:db8::1" is a duplicate"
  const d = draft();
  d.servers[1].ipWeights = [{ ip: '2001:db8::1', weight: 2, cost: '' }, { ip: '2001:DB8:0::1', weight: 3, cost: '' }];
  assert.ok(errors(d).some((m) => m.includes('IP не должны повторяться')));
});

test('failover: a DNS-pool reserve must be the only reserve', () => {
  // "in failover mode a DNS-pool reserve must be the only reserve"
  const d = draft();
  d.balanceMode = 'failover';
  d.servers = model.withCanonicalFailoverRoles([...d.servers, { ...d.servers[0], _key: 'c', name: 'srv3', host: '192.0.2.30' }]);
  assert.ok(errors(d).some((m) => m.includes('единственным резервным')));

  const pref = draft();
  pref.balanceMode = 'failover';
  pref.servers = model.withCanonicalFailoverRoles([{ ...pref.servers[1], preferredIP: '192.0.2.50' }, pref.servers[0]]);
  assert.ok(errors(pref).some((m) => m.includes('основным IP')));

  const ok = draft();
  ok.balanceMode = 'failover';
  ok.servers = model.withCanonicalFailoverRoles(ok.servers);
  assert.deepEqual(errors(ok), []);
});

test('server names must not collide with DNS-pool slot names', () => {
  // "servers name "srv2_10" collides with DNS-pool server "srv2" slot names"
  const d = draft();
  d.servers[0].name = 'srv2_10';
  assert.ok(errors(d).some((m) => m.includes('DNS-пула srv2')));
  d.servers[0].name = 'srv2_x';
  assert.deepEqual(errors(d), []);
});

test('expert layer cannot override balancing of a DNS-pool route', () => {
  // "custom_fragment cannot override DNS pool server or balancing directives"
  for (const line of ['balance roundrobin', '  server extra 192.0.2.99:443', 'default-server inter 3s', 'HASH-TYPE consistent', 'server-template x 2 a.example.com:443']) {
    const d = draft();
    d.expertOverride = `timeout connect 5s\n${line}`;
    assert.ok(errors(d).some((m) => m.includes('DNS-пулом')), line);
    d.servers = [d.servers[0]];
    assert.deepEqual(errors(d), [], `${line} without DNS pool`);
  }
});

test('expert layer line limit counts the directive, not its indentation', () => {
  const d = draft();
  d.servers = [d.servers[0]];
  d.expertOverride = `    ${'a'.repeat(512)}`; // stored fragments are indented by four spaces
  assert.deepEqual(errors(d), []);
  d.expertOverride = 'a'.repeat(513);
  assert.ok(errors(d).some((m) => m.includes('512')));
});

test('route name must not contain control characters', () => {
  // "route fields cannot contain control characters"
  const d = draft();
  d.name = 'edge\tmsk';
  assert.ok(errors(d).some((m) => m.includes('управляющие символы')));
  d.name = 'edge msk';
  assert.deepEqual(errors(d), []);
});

test('DNS primary with a reserve keeps client persistence and first-server selection', () => {
  const d = draft();
  d.servers.reverse();
  d.balanceMode = 'failover';
  d.servers = model.withCanonicalFailoverRoles(d.servers);
  d.stickyMode = 'source_table';
  d.stickyTTL = '24h';
  d.balanceAlgorithm = 'leastconn';
  assert.equal(model.stickyApplicable(d), true);
  assert.deepEqual(errors(d), []);
  const payload = model.routePayload(d, true);
  assert.equal(payload.sticky_mode, 'source_table');
  assert.equal(payload.sticky_ttl, '24h');
  assert.equal(payload.balance_algorithm, 'leastconn');
  assert.deepEqual(payload.servers.map(s => s.backup), [false, true]);
  const loaded = model.routeToDraft({ ...payload, id: '00000000-0000-0000-0000-000000000001', version: 1 } as any);
  const saved = model.routePayload(loaded, true);
  assert.equal(saved.sticky_mode, 'source_table');
  assert.equal(saved.sticky_ttl, '24h');
  assert.deepEqual(saved.servers.map(s => s.backup), [false, true]);
  d.stickyTTL = '0h';
  assert.ok(errors(d).length > 0);
});

test('legacy failover defaults remain non-sticky while explicit choices survive mode changes', () => {
  const d = draft();
  d.balanceMode = 'failover';
  d.servers = model.withCanonicalFailoverRoles(d.servers);
  assert.equal(model.effectiveStickyMode(d), 'none');
  d.stickyMode = 'source_table';
  for (const mode of ['pool', 'failover'] as const) {
    d.balanceMode = mode;
    assert.equal(model.routePayload(d, true).sticky_mode, 'source_table');
  }
});

test('backup roles reject agent weighting that cannot distinguish reserves', () => {
  const d = draft();
  d.balanceMode = 'failover';
  d.servers = model.withCanonicalFailoverRoles(d.servers);
  d.stickyMode = 'source_table';
  d.balanceAlgorithm = 'leastping';
  assert.ok(errors(d).some(e => e.includes('С резервом')));
  d.balanceAlgorithm = 'leastconn';
  d.leastpingTolerancePct = 10;
  assert.ok(errors(d).some(e => e.includes('толерантность')));
  d.leastpingTolerancePct = 0;
  assert.deepEqual(errors(d), []);
});

test('reopening a pre-2.2.0 failover route resends its empty distribution', () => {
  const d = draft();
  d.balanceMode = 'failover';
  d.servers = model.withCanonicalFailoverRoles(d.servers);
  const stored = { ...model.routePayload(d, true), id: 'r1', node_id: 'n1', version: 3, snis: ['app.example.com'] } as Record<string, unknown>;
  for (const [sticky_enabled, balance_algorithm] of [[true, ''], [false, 'leastconn']] as const) {
    const record = { ...stored, sticky_mode: '', sticky_enabled, balance_algorithm, balance_mode: 'failover',
      servers: (stored.servers as object[]).map((s, i) => ({ ...s, id: `s${i}` })) };
    const payload = model.routePayload(model.routeToDraft(record as never), true);
    assert.equal(payload.sticky_mode, '');
    assert.equal(payload.sticky_enabled, sticky_enabled);
    assert.equal(payload.balance_algorithm, balance_algorithm);
    // An explicit choice still travels.
    const edited = model.routeToDraft(record as never);
    edited.stickyMode = 'source_table';
    assert.equal(model.routePayload(edited, true).sticky_mode, 'source_table');
  }
});

test('IPv4 and IPv6-only can share a port, dual-stack overlaps both', () => {
  for (const [left, right, conflict] of [
    ['*', 'ipv6-only', false], ['0.0.0.0', '2001:db8::1', false], ['ipv6-only', '192.0.2.1', false],
    ['*', '192.0.2.1', true], ['ipv6-only', '2001:db8::1', true], ['dual-stack', '*', true],
    ['dual-stack', 'ipv6-only', true], ['::', '192.0.2.1', true],
  ] as const) {
    for (const [listenerIP, peerIP] of [[left, right], [right, left]]) {
      const d = { ...draft(), listenerIP };
      const peer = { id: 'peer', listener_ip: peerIP, listener_port: 443 } as import('../src/lib/contracts.ts').RouteRecord;
      assert.equal(model.validateRouteDraft(d, [peer]).some(e => e.field === 'listener'), conflict, listenerIP + ' / ' + peerIP);
    }
  }
});

test('kernel limits never widen a single-family wildcard', () => {
  const d = draft();
  d.clientBandwidthEnabled = true;
  d.clientDownloadMbps = 10;
  d.shaperMode = 'kernel';
  assert.match(model.renderRoutePreview(d, []).config, /nf-kernel-shaper listen=0\.0\.0\.0 /);
  d.listenerIP = 'dual-stack';
  assert.match(model.renderRoutePreview(d, []).config, /nf-kernel-shaper listen=:: /);
  d.listenerIP = 'ipv6-only';
  assert.ok(model.validateRouteDraft(d, []).some(e => e.field === 'bandwidth'));
  assert.doesNotMatch(model.renderRoutePreview(d, []).config, /nf-kernel-shaper/);
  d.shaperMode = 'haproxy';
  assert.deepEqual(errors(d), []);
});
