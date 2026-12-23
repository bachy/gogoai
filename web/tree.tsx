import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import type { ClientMsg, RevView, ViewState } from '../shared/protocol.js';
import { currentNode, graph } from '../shared/graph.js';
import { t } from '../shared/i18n.js';

const H = 25, LANE = 44, GUTTER = 32; // hauteur d'une rangée, largeur d'une colonne, marge des numéros
const x = (lane: number) => GUTTER + lane * LANE + LANE / 2;
const y = (row: number) => row * H + H / 2;

/** Arbre complet : la partie à gauche, chaque variante dans sa colonne, en face des mêmes numéros de coup. */
export function TreePanel({ view, send }: { view: ViewState; send: (m: ClientMsg) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const nodes = useMemo(() => graph(view), [view]);
  const here = currentNode(nodes, view);
  const cur = nodes[here];
  const path = new Set<number>(); // de la position affichée jusqu'au début de la partie
  for (let i = here; i >= 0; i = nodes[i].parent) path.add(i);
  const moments = new Map(view.moments.map((m) => [m.n, m]));

  // garde la position affichée visible, avec un peu de marge
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !cur) return;
    const top = y(cur.row), left = x(cur.lane);
    if (top < el.scrollTop + 4 * H || top > el.scrollTop + el.clientHeight - 4 * H) el.scrollTop = top - el.clientHeight / 2;
    if (left < el.scrollLeft + GUTTER + LANE / 2 || left > el.scrollLeft + el.clientWidth - LANE) el.scrollLeft = left - el.clientWidth / 2;
  }, [cur?.ref, cur?.lane, cur?.row, view.game.id]);

  const lanes = nodes.reduce((m, r) => Math.max(m, r.lane), 0) + 1;
  const rows = nodes.reduce((m, r) => Math.max(m, r.row), 0) + 1;
  const width = GUTTER + lanes * LANE + 4;
  const edges = nodes.map((r, i) => {
    if (r.parent < 0) return null;
    const p = nodes[r.parent], x0 = x(p.lane), x1 = x(r.lane), y0 = y(p.row), y1 = y(r.row), mid = y0 + H / 2;
    // un départ de branche passe entre deux rangées, pour ne traverser aucune pierre
    const d = p.lane === r.lane ? `M${x0},${y0}V${y1}`
      : r.row === p.row && r.lane === p.lane + 1 ? `M${x0},${y0}H${x1}`
      : `M${x0},${y0}V${mid}H${x1}V${y1}`;
    return { i, d, cls: (r.rev?.owner ?? '') + (r.rev?.idea ? ' idea' : '') + (path.has(i) ? ' on' : '') };
  }).filter((e) => e !== null);
  edges.sort((a, b) => +path.has(a.i) - +path.has(b.i)); // le chemin affiché par-dessus

  return (
    <div class="tree">
      <div class="scroll" ref={box}>
        <div class="graph" style={{ width: `${width}px`, height: `${rows * H}px` }}>
          {cur && <div class="band" style={{ top: `${cur.row * H}px`, height: `${H}px` }} />}
          <svg width={width} height={rows * H}>
            {edges.map((e) => <path key={e.i} d={e.d} class={e.cls} />)}
          </svg>
          {nodes.map((r, i) => (
            <button key={r.ref} data-ref={r.ref}
              class={'node ' + (r.move ? (r.move.color === 'B' ? 'b' : 'w') : 'pos') + (i === here ? ' here' : '') + (!r.rev && moments.has(r.row) ? ' key' : '')}
              style={{ left: `${x(r.lane)}px`, top: `${y(r.row)}px` }}
              title={r.rev ? `${r.ref}${r.rev.title ? ` · ${r.rev.title}` : ''}` : moments.has(r.row) ? t('tree.moment', { label: moments.get(r.row)!.label }) : `${t('ref.move')} ${r.row}`}
              onClick={() => send({ type: 'show', ref: r.ref })}>
              {r.move ? r.move.p : r.rev ? '◆' : '·'}
            </button>
          ))}
          {nodes.filter((r) => r.first).map((r) => (
            <button key={`t${r.rev!.id}`} class={`tag ${r.rev!.owner}${r.rev!.idea ? ' idea' : ''}`} title={r.rev!.idea ? `${t('tree.idea')}${r.rev!.title ? ` · ${r.rev!.title}` : ''}` : r.rev!.title}
              style={{ left: `${x(r.lane)}px`, top: `${y(r.row - 1)}px` }}
              onClick={() => send({ type: 'show', ref: r.ref })}>{r.rev!.idea && '★ '}{r.rev!.id}</button>
          ))}
          <div class="gutter" style={{ width: `${GUTTER}px` }}>
            {Array.from({ length: rows }, (_, n) => (
              <div key={n} class={(cur?.row === n ? 'here' : '') + (moments.has(n) ? ' key' : '')} style={{ height: `${H}px`, lineHeight: `${H}px` }}>{n}</div>
            ))}
          </div>
        </div>
      </div>
      {cur?.rev ? <Detail r={cur.rev} view={view} send={send} />
        : cur && moments.has(cur.row) && <div class="detail">{t('tree.moment', { label: moments.get(cur.row)!.label })} <span class="loss">−{Math.round(moments.get(cur.row)!.loss)}</span></div>}
    </div>
  );
}

/** Variante affichée : titre complet, renommer, supprimer. */
function Detail({ r, view, send }: { r: RevView; view: ViewState; send: (m: ClientMsg) => void }) {
  const rename = () => {
    const title = prompt(t('tree.renamePrompt', { id: r.id }), r.title ?? '');
    if (title !== null) send({ type: 'rename-rev', id: r.id, title });
  };
  const remove = () => {
    const sub = view.tree.some((c) => c.parent === r.id);
    if (confirm(t(sub ? 'tree.deleteSub' : 'tree.delete', { id: r.id }))) send({ type: 'delete-rev', id: r.id });
  };
  return (
    <div class="detail">
      <b class={r.owner + (r.idea ? ' idea' : '')}>{r.idea && '★ '}{r.id}</b> {r.title ?? t(r.idea ? 'tree.idea' : r.owner === 'user' ? 'trial' : 'tree.coachVariation')}
      {r.idea && r.title && <span class="muted"> · {t('tree.idea')}</span>}
      <div class="acts"><button onClick={rename}>{t('tree.rename')}</button><button onClick={remove}>{t('tree.remove')}</button></div>
    </div>
  );
}
