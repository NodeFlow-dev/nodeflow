import { Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { t } from '../../i18n';

interface Props {
  routeName: string;
  nodeNames: string[];
  label: string;
  busy: boolean;
  onSubmit: (enable: boolean) => Promise<void>;
}

export function AssignAction({ routeName, nodeNames, label, busy, onSubmit }: Props) {
  const [enable, setEnable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  return <>
    <Checkbox label={t('assign.enableNow')} checked={enable} disabled={busy}
      onChange={event => setEnable(event.currentTarget.checked)} />
    <Button loading={busy} disabled={!nodeNames.length} onClick={() => enable ? setConfirming(true) : void onSubmit(false)}>{label}</Button>
    <Modal opened={confirming} onClose={() => setConfirming(false)} title={t('assign.confirmEnable')}>
      <Stack>
        <Text>{t('assign.enableWarning', { name: routeName })}</Text>
        <Text size="sm"><strong>{t('templates.targetNodes')}</strong> · {nodeNames.join(', ')}</Text>
        <Group justify="flex-end">
          <Button data-autofocus variant="default" onClick={() => setConfirming(false)}>{t('node.cancel')}</Button>
          <Button color="orange" disabled={busy || !nodeNames.length} onClick={() => { setConfirming(false); void onSubmit(true); }}>{t('assign.enableNow')}</Button>
        </Group>
      </Stack>
    </Modal>
  </>;
}
