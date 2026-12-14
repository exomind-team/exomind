import { useEffect, useMemo, useState } from 'react';
import type { BetaClient, BetaEvent } from './client';
import type { BetaTimelinePage } from './timeblocks-types';
import { assertDirectory, type MemberDirectory } from './members';

export function useMembers(client: BetaClient, profile: string, page: BetaTimelinePage | null, active: boolean) {
  const api = client.members;
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState<MemberDirectory>();
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(new Set<string>());
  const ids = useMemo(() => page?.items.flatMap(item => item.kind === 'capture'
    && item.record.tags?.some(tag => tag.startsWith('id1.signature:')) ? [item.record.event_id] : []).join(',') ?? '', [page]);
  const watermark = page?.highwater;
  useEffect(() => {
    if (!api || !active) return;
    let current = true;
    const timer = setTimeout(() => {
      current = false;
      setDirectory(undefined);
      setVerified(new Set());
      setError('成员核验超时，请刷新。');
    }, 15000);
    void (async () => {
      const result = assertDirectory(profile, await api.directory(profile));
      const wanted = ids ? ids.split(',') : [];
      const confirmed = new Set<string>();
      for (let start = 0; current && start < wanted.length; start += 100) {
        const batch = wanted.slice(start, start + 100);
        const found = await api.verified(profile, batch);
        for (const id of found) if (batch.includes(id)) confirmed.add(id);
      }
      if (!current) return;
      setDirectory(result);
      setVerified(confirmed);
      setError('');
    })().catch(() => {
      if (!current) return;
      setVerified(new Set());
      setDirectory(undefined);
      setError('未能核对本档案成员，请检查服务版本或重新读取。');
    }).finally(() => clearTimeout(timer));
    return () => { current = false; clearTimeout(timer); };
  }, [api, active, profile, watermark, revision, ids]);

  const matches = useMemo(() => new Map(directory?.members.filter(card => card.trusted)
    .map(card => [card.subject + '/' + card.device_id, card])), [directory]);
  function author(record: BetaEvent) {
    if (!verified.has(record.event_id) || record.profile_id !== profile) return undefined;
    return matches.get(record.author_id + '/' + record.device_id);
  }
  return { directory, error, author, verified, refresh: () => setRevision(value => value + 1) };
}
