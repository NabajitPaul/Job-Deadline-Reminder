import { AdCard, ErrorBox, Spinner, useApp } from './ui';
import { GROUPS, inGroup, type GroupKey } from './groups';
import { useAds } from './useAds';

export default function CategoryScreen({ group }: { group: GroupKey }) {
  const { go } = useApp();
  const { ads, err, load } = useAds();
  const g = GROUPS.find((x) => x.key === group)!;
  const list = ads ? inGroup(ads, group).sort((a, b) => (a.deadline?.date ?? '9').localeCompare(b.deadline?.date ?? '9')) : [];
  return (
    <>
      <button className="back" onClick={() => go('/')}>‹ Home</button>
      <h1>{g.label}{ads ? ` (${list.length})` : ''}</h1>
      <p className="mut">{g.about}</p>
      {err ? <ErrorBox msg={err} retry={load} /> : !ads ? <Spinner /> : list.length === 0
        ? <div className="empty"><b>Nothing here yet</b>No saved advertisement is in this category right now.</div>
        : list.map((a) => <AdCard key={a.id} ad={a} />)}
    </>
  );
}
