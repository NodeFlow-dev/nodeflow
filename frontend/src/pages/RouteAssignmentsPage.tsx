import { AssignAction } from '../features/routes/AssignAction';
import { Alert, Button, Group, Modal, MultiSelect, Select, Stack, Table, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { assignNode, listAssignments, removeAssignment, type Assignment } from '../features/routes/assignments';
import { templateNodes } from '../features/routes/templates';
import { t } from '../i18n';
import { demoSuffix } from '../lib/navigation';

function listener(row: Assignment) {
  return `${row.listener_ip || '*'}:${row.listener_port} · ${row.snis?.join(', ') || t('templates.fallback')}`;
}

export default function RouteAssignmentsPage() {
  const location = useLocation();
  const suffix = demoSuffix(location.search);
  const demo = Boolean(suffix);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const catalog = useQuery({ queryKey: ['route-assignments', demo], queryFn: () => listAssignments(demo),
    refetchInterval: query => query.state.data?.some(row => row.delete_pending) ? 5000 : false,
  });
  const nodes = useQuery({ queryKey: ['assignment-nodes', demo], queryFn: templateNodes });
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [initialRoute, setInitialRoute] = useState<string | null>(location.state?.assignedRoute ?? null);
  const [targets, setTargets] = useState<string[]>([]);
  const [removing, setRemoving] = useState<Assignment | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const grouped = new Map<string, Assignment[]>();
  for (const row of catalog.data ?? []) {
    const group = grouped.get(row.key);
    if (group) group.push(row);
    else grouped.set(row.key, [row]);
  }
  const names = new Map(nodes.data?.map(n => [n.id, n.name]));
  const name = (id: string) => names.get(id) ?? id;
  const options = (nodes.data ?? []).map(n => ({ value: n.id, label: n.name }));
  const selectedKey = selected ?? catalog.data?.find(row => row.id === initialRoute)?.key;
  const members = grouped.get(selectedKey ?? '') ?? [];
  const source = members.find(row => !row.delete_pending);
  const available = options.filter(n => !members.some(row => row.node_id === n.value));
  const groups = [...grouped.values()].filter(rows =>
    [rows[0].name, listener(rows[0]), ...rows.map(row => name(row.node_id))].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const refresh = async () => {
    await Promise.all([catalog.refetch(), cache.invalidateQueries({ queryKey: ['node-detail'] }), cache.invalidateQueries({ queryKey: ['overview'] })]);
  };
  const assign = async (enable: boolean) => {
    if (!source || busy) return;
    setBusy(true);
    const failed: string[] = [];
    const messages: string[] = [];
    try {
      for (const id of targets) {
        try { await assignNode(source, id, demo, enable); }
        catch (error) { failed.push(id); messages.push(`${name(id)} — ${error instanceof Error ? error.message : String(error)}`); }
      }
      setTargets(failed);
      setErrors(messages);
      await refresh();
    } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!removing || busy) return;
    setBusy(true);
    setErrors([]);
    try {
      await removeAssignment(removing, demo);
      await refresh();
    } catch (error) { setErrors([error instanceof Error ? error.message : String(error)]); }
    finally { setRemoving(null); setBusy(false); }
  };
  const queryError = catalog.error ?? nodes.error;
  return <main className="nf-page">
    <PageHeader title={t('nodes.routes')} description={t('assign.about')} actions={
      <Button leftSection={<IconPlus size={16} />} disabled={!options.length} onClick={() => setCreating(true)}>{t('nodes.addRoute')}</Button>
    } />
    <Stack className="nf-surface" p="md" gap="md">
      <TextInput maw={360} aria-label={t('node.searchRoutes2')} placeholder={t('node.searchRoutes')} leftSection={<IconSearch size={16} />} value={search} onChange={e => setSearch(e.currentTarget.value)} />
      {queryError && <Alert color="red">{queryError.message} <Button variant="subtle" onClick={() => { void catalog.refetch(); void nodes.refetch(); }}>{t('app.retry')}</Button></Alert>}
      {catalog.isPending ? <Text>{t('templates.loading')}</Text> : !groups.length ? <Text c="dimmed">{search ? t('assign.empty') : t('nodes.noRoutesYet')}</Text> :
        <Table.ScrollContainer minWidth={500}><Table verticalSpacing="sm">
          <Table.Thead><Table.Tr><Table.Th>{t('nodes.route')}</Table.Th><Table.Th>{t('assign.members')}</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>{groups.map(rows => <Table.Tr key={rows[0].key}>
            <Table.Td><Text fw={600}>{rows[0].name}</Text><Text size="xs" c="dimmed">{listener(rows[0])}</Text></Table.Td>
            <Table.Td>{[...new Set(rows.map(r => name(r.node_id)))].join(', ')}</Table.Td>
            <Table.Td align="right"><Button size="xs" variant="default" onClick={() => { setSelected(rows[0].key); setTargets([]); setErrors([]); }}>{t('assign.add')}</Button></Table.Td>
          </Table.Tr>)}</Table.Tbody>
        </Table></Table.ScrollContainer>}
    </Stack>
    <Modal opened={!!selectedKey && !removing && (!!members.length || !!errors.length)} onClose={() => { if (!busy) { setSelected(null); setInitialRoute(null); } }} title={members[0]?.name ?? t('assign.members')} size="lg">
      <Stack>
        <Text fw={600}>{t('assign.members')}</Text>
        {members.map(row => <Group key={row.id} justify="space-between">
          <div><Text>{name(row.node_id)}</Text><Text size="xs" c="dimmed">{row.delete_pending ? t('assign.pending') : row.enabled ? t('assign.enabled') : t('node.disabled')}</Text></div>
          <Group gap="xs">
            <Button component={Link} to={`/nodes/${row.node_id}/routes/${row.id}/edit${suffix}`} disabled={busy} size="xs" variant="default">{t('node.edit')}</Button>
            <Button size="xs" color="red" variant="subtle" disabled={busy || row.delete_pending} onClick={() => setRemoving(row)}>{t('assign.remove')}</Button>
          </Group>
        </Group>)}
        {source && available.length > 0 && <>
          <MultiSelect searchable label={t('templates.targetNodes')} data={available} value={targets} onChange={setTargets} disabled={busy} />
          <AssignAction key={source.key} routeName={source.name} nodeNames={targets.map(name)} label={t('assign.add')} busy={busy} onSubmit={assign} />
        </>}
        {errors.map(error => <Alert color="red" key={error}>{error}</Alert>)}
      </Stack>
    </Modal>
    <Modal opened={!!removing} onClose={() => !busy && setRemoving(null)} title={t('assign.remove')}>
      {removing && <Stack><Text>{t('assign.confirm', { route: removing.name, node: name(removing.node_id) })}</Text>
        <Group justify="flex-end"><Button variant="default" disabled={busy} onClick={() => setRemoving(null)}>{t('node.cancel')}</Button>
          <Button color="red" loading={busy} onClick={() => void remove()}>{t('assign.remove')}</Button></Group></Stack>}
    </Modal>
    <Modal opened={creating} onClose={() => setCreating(false)} title={t('nodes.addRoute')}>
      <Select label={t('assign.first')} searchable data={options} onChange={id => id && navigate(`/nodes/${id}/routes/new${suffix}`, { state: { fromRouteCatalog: true } })} />
    </Modal>
  </main>;
}
