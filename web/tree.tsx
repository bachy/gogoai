import { useEffect, useRef, useState } from 'preact/hooks';
import type { ClientMsg, RevView, ViewState } from '../shared/protocol.js';

/** Arbre vertical : le tronc est la partie, chaque variante est accrochée au coup d'où elle part. */
export function TreePanel({ view, send }: { view: ViewState; send: (m: ClientMsg) => void }) {
  const [open, setOpen] = useState<Set<number>>(new Set()); // replis ouverts, par premier coup
  useEffect(() => setOpen(new Set()), [view.game.id]);
  const box = useRef<HTMLDivElement>(null);
  const cur = view.cursor;
  useEffect(() => { box.current?.querySelector('.here')?.scrollIntoView({ block: 'nearest' }); }, [view.n, cur?.rev, cur?.step, view.tree.length]);

  const byId = new Map(view.tree.map((r) => [r.id, r]));
  // variante qui porte vraiment le pas affiché (le début d'une sous-variante appartient à son parent)
  let holder = cur ? byId.get(cur.rev) : undefined;
  while (cur && holder?.parent && cur.step <= holder.at) holder = byId.get(holder.parent);
  const path = new Set<string>();
  for (let r = cur ? byId.get(cur.rev) : undefined; r; r = r.parent ? byId.get(r.parent) : undefined) path.add(r.id);

  const moments = new Map(view.moments.map((m) => [Math.max(0, m.n - 1), m]));
  const shown = new Set([0, view.game.total, view.n, ...moments.keys(), ...view.tree.map((r) => r.n)]);
  const rows: preact.JSX.Element[] = [];
  for (let n = 0; n <= view.game.total; n++) {
    if (!shown.has(n)) {
      let end = n;
      while (end < view.game.total && !shown.has(end + 1)) end++;
      if (!open.has(n)) {
        rows.push(<button key={`f${n}`} class="fold" title="Déplier" onClick={() => setOpen(new Set([...open, n]))}>⋮ {end > n ? `${n} à ${end}` : n}</button>);
        n = end;
        continue;
      }
      for (let k = n; k <= end; k++) rows.push(<Turn key={`t${k}`} n={k} view={view} send={send} />);
      n = end;
      continue;
    }
    rows.push(<Turn key={`t${n}`} n={n} view={view} send={send} moment={moments.get(n)?.label} />);
    for (const r of view.tree.filter((x) => x.n === n))
      rows.push(<Branch key={r.id} r={r} view={view} send={send} here={holder?.id === r.id} onPath={path.has(r.id)} />);
  }
  return (
    <div class="tree" ref={box}>
      {rows}
      {view.tree.length === 0 && <div class="hint">Les variantes du coach et tes essais s'ajoutent ici.</div>}
    </div>
  );
}

function Turn({ n, view, send, moment }: { n: number; view: ViewState; send: (m: ClientMsg) => void; moment?: string }) {
  const here = !view.cursor && view.n === n;
  return (
    <button class={'turn' + (here ? ' here' : '') + (moment ? ' key' : '')} title={moment ? `Moment clé : ${moment}` : undefined}
      onClick={() => send({ type: 'goto', n })}>
      {n === 0 ? 'début' : n === view.game.total ? `${n} · fin` : n}{moment && <span class="what">{moment}</span>}
    </button>
  );
}

function Branch({ r, view, send, here, onPath }: { r: RevView; view: ViewState; send: (m: ClientMsg) => void; here: boolean; onPath: boolean }) {
  const step = view.cursor?.step ?? 0;
  const rename = () => {
    const t = prompt(`Titre de ${r.id}`, r.title ?? '');
    if (t !== null) send({ type: 'rename-rev', id: r.id, title: t });
  };
  const remove = () => {
    const sub = view.tree.some((x) => x.parent === r.id) ? ' et ses sous-variantes' : '';
    if (confirm(`Supprimer ${r.id}${sub} ?`)) send({ type: 'delete-rev', id: r.id });
  };
  const summary = r.title ?? (r.moves.slice(0, 4).map((m) => m.p).join(' ') || 'position annotée');
  return (
    <div class={`branch ${r.owner}` + (here ? ' here' : '') + (onPath ? ' path' : '')} style={{ marginLeft: `${0.9 + Math.min(r.depth, 4) * 0.7}rem` }}>
      <div class="head">
        <button class="name" title={`${r.id} · ${r.owner === 'user' ? 'essai' : 'coach'} · ${summary}`} onClick={() => send({ type: 'show', ref: r.id })}>
          <b>{r.id}</b> {summary}
        </button>
        {here && <button class="act" title="Renommer" onClick={rename}>✎</button>}
        {here && <button class="act" title="Supprimer" onClick={remove}>✕</button>}
      </div>
      {onPath && r.moves.length > 0 && (
        <div class="steps">
          {r.moves.map((m, i) => {
            const k = r.at + i + 1;
            return (
              <button class={`step ${m.color === 'B' ? 'b' : 'w'}` + (here && step === k ? ' on' : '')} title={`${r.id}.${k}`}
                onClick={() => send({ type: 'show', ref: `${r.id}.${k}` })}>{k} {m.p}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}
