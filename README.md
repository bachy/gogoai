# <img src="docs/icon.png" width="48" align="top" alt=""> gogoai

Revue de parties de go en local : **chat avec Claude à gauche, arbre des variantes au milieu, goban à droite**.
Claude commente, pose des marques, joue des variantes et vérifie tout avec **KataGo en local**.
L'IA passe par Claude Code (abonnement), sans clé API.

![Le coach montre le moment clé : la coupe en K5, avec les groupes marqués](docs/revue.webp)

Le coach montre **un moment à la fois** : il affiche la position, marque les pierres dont il parle, montre le bon coup
et l'explique, sans devinettes. Chaque lecture est vérifiée par un outil (KataGo, libertés, statut des groupes).

Chaque variante est **enregistrée dans l'arbre de la partie** avec une étiquette stable (V2, V2a…).
Le coach les cite dans le chat ; un clic réaffiche la position exacte, même longtemps après.

![L'arbre des variantes et les références cliquables du chat](docs/variante.webp)

Sous le chat : joueurs, coup courant, navigation, mode essai et **courbe d'avance** cliquable.
Le panneau « Parties » liste les dernières parties OGS et les **moments clés** calculés par le serveur
(pertes, points ignorés plusieurs tours de suite).

![Panneau des parties OGS et des moments clés](docs/parties.webp)

## Lancer

```bash
bin/gogoai              # serveur + fenêtre Chromium (fermer la fenêtre arrête le serveur)
```

Raccourci dans le menu : `scripts/install-desktop.sh`.

## Installation

Prérequis : Node 20+, `katago` (≥ 1.13, backend CUDA ou OpenCL), Chromium, Claude Code connecté à un abonnement.

```bash
npm install
# réseau KataGo (b18 recommandé : https://katagotraining.org/networks/)
ln -s /chemin/vers/kata1-b18c384nbt-….bin.gz katago/b18.bin.gz
```

Joueur OGS et autres réglages : `config.local.json` (voir Configuration).

Développement :

```bash
npm run dev                  # serveur (tsx watch, port 8787) + Vite (port 5173, proxy /ws)
scripts/server.sh start|stop|restart   # serveur seul en arrière-plan (log : data/server.log)
npm test                     # tests (coordonnées, SGF, règles, arbre des variantes, démonstrations, stats)
npm run typecheck
```

## Utilisation

- **Parties** : liste des dernières parties OGS de bhbh, ou ouverture par id/lien. L'analyse KataGo
  de toute la partie démarre en fond (≈ 10 min pour 260 coups, en cache ensuite) ; la courbe d'avance
  se remplit au fur et à mesure, les moments clés apparaissent à la fin
  et **le coach commence alors la revue tout seul**, sauf si la conversation sur cette partie a déjà commencé.
- **Navigation** : ↑ ↓ le long de la partie ou de la variante (Maj : ±10 coups), ← → d'une branche à l'autre, Origine/Fin,
  clic sur la courbe, numéro de coup. Les flèches marchent aussi dans la zone de message vide.
- **Arbre** : tous les coups, une rangée par coup. La partie est à gauche, les variantes du coach (bleu) et tes essais
  (vert) sont en parallèle, une colonne chacun ; un clic affiche la position. « V2.3 » est la position après la 3e pierre
  de V2. Une suite déjà jouée rouvre sa variante ; un numéro supprimé n'est jamais réutilisé. Enregistré dans
  `data/arbres/<id>.json`.
- **Coups IA** : les coups candidats de KataGo sur le goban, avec les points perdus par rapport au meilleur (bleu), du vert
  au rouge. « joué » : le coup joué ensuite. Le dernier coup porte sa perte s'il a coûté 1,2 point ou plus. Survoler un
  candidat montre la suite prévue. Dans une variante, l'analyse se fait à la demande (quelques secondes).
- **Territoire** : qui contrôle quoi selon KataGo ; un carré sur une pierre signale une pierre morte.
- **« Pourquoi ce groupe est mort ? »** : le coach ajoute à l'arbre les tentatives sérieuses et leur réfutation
  (15 à 45 s). Ce sont des estimations de KataGo, pas une preuve ; si une branche contredit l'estimation, le
  statut est annoncé « douteux ».
- **Clic sur le goban** : montre un point au coach (joint au message suivant).
- **Essai** : un clic pose une pierre (dans l'arbre) ; « Annuler un coup », « Retour à la partie », Échap.
- Chaque message au coach est précédé d'une ligne `[goban: partie … · coup … · V2.3 … · point montré …]`.
- **Stop** interrompt la réponse ; la conversation reprend ensuite (`--resume`). Une conversation par partie.

## Architecture

```
Navigateur (Preact + Shudan) ──WebSocket /ws──┐
                                              ▼
              server/main.ts (Node, 127.0.0.1:8787)
               ├─ session.ts   partie, position affichée, essais, marques → vue poussée au navigateur
               ├─ overlay.ts   avis de KataGo affiché sur le goban
               ├─ tree.ts      arbre des variantes, étiquettes, enregistrement
               ├─ demo.ts      tentatives et réfutations pour un groupe
               ├─ katago.ts    `katago analysis` (JSON lignes) ; analyse ponctuelle prioritaire :
               │               elle interrompt l'analyse de fond, qui reprend ensuite
               ├─ analysis.ts  analyse complète par paquets de 8 tours, cache data/analysis/
               ├─ stats.ts     pertes, suivis, punitions ratées, points ignorés, moments clés
               ├─ ogs.ts       liste des parties + SGF (cache data/sgf/)
               ├─ tools.ts     outils du coach (réponses texte courtes)
               ├─ mcp.ts       serveur MCP HTTP intégré (/mcp, jeton Bearer)
               └─ claude.ts    `claude -p` stream-json, un processus par partie
```

Le processus `claude` est isolé de la configuration de l'utilisateur :
`--setting-sources ''` (ni CLAUDE.md, ni hooks, ni plugins), `--tools ''` (aucun outil intégré),
`--strict-mcp-config` + seulement `mcp__goban__*`, `--permission-mode dontAsk`, dossier de travail vide
`data/claude-cwd/`. Prompt du coach : `coach.md`.

## Configuration

Valeurs par défaut dans `server/config.ts`, surchargées par `config.json` puis `config.local.json` :

| clé | défaut | rôle |
|---|---|---|
| `ogsUser` / `ogsId` | bhbh / 2006163 | joueur OGS |
| `katago.model` | `katago/b18.bin.gz` | réseau (lien vers celui de KaTrain) |
| `katago.fullVisits` | 100 | visites par tour, analyse de fond |
| `katago.pointVisits` | 500 | visites, analyse ponctuelle (≈ 8 s) |
| `katago.demoVisits` / `demoSeconds` | 120 / 45 | démonstration de statut : visites par position, durée maximale |
| `claude.model` | opus | modèle du coach |

## KataGo sur cette machine (mesuré le 18/12/2026)

- GTX 1660 Ti Max-Q (6 Go, plafonnée à 35 W) : **le FP16 donne des NaN** → `useFP16 = false` dans
  `katago/analysis.cfg`. OpenCL (binaire KaTrain) : échec `CL_OUT_OF_RESOURCES`.
- Débit mesuré avec `b18` en FP32 : **≈ 65 visites/s** ; `b40` (zhizi, 824 Mo, dans `/usr/share/katago`) serait
  environ 4 fois plus lent : non retenu (lien `katago/b40.bin.gz` disponible).
- Seuils des stats (`THRESH` dans `server/stats.ts`) réglés sur les parties 93442676 et 93439583 : on retrouve
  72-104 K5 ignoré, 110-146 F16 ignoré et 141-151 G9/H8 ignoré (attendus du plan : 84-104, 118-141, 143-151).
  Tests dans `test/stats.test.ts`, analyses figées dans `test/fixtures/`. À 100 visites, KataGo rate parfois
  un point un tour donné : une séquence tolère un tour manquant (`ignoreMaxGap`).

## Crédits

Apparence du goban (fond « Plain », pierres noires « Night », blanches « Plain », ombre) : reprise de la bibliothèque
[goban](https://github.com/online-go/goban) d'Online-Go.com, licence Apache 2.0, ainsi que les seuils de qualité des coups. `web/stone-black.png` est un rendu de
leur formule (texte de la licence : `licences/goban-apache-2.0.txt`), `web/stone-white.svg` et les ombres de `web/style.css` sont adaptés de leurs définitions.

## Scripts

- `scripts/mcp-call.sh outil '{"arg":…}'` : appelle un outil MCP du serveur en marche.
- `scripts/ws-chat.ts "message" [idPartie] [coup]` : envoie un message au coach et affiche le flux.
- `scripts/moments.ts <id>` : stats et moments clés d'une partie de test analysée.
- `scripts/analyze-fixtures.ts` : analyse les parties de test.
- `scripts/shot.ts sortie.png ["js"] [attente]` : capture de l'interface (Chromium headless, CDP).
- `GOGOAI_DATA=/tmp/demo GOGOAI_PORT=8788` (et `GOGOAI_DIST` pour un build à part) : instance séparée,
  utilisée pour les captures du README sans toucher à la vraie conversation.
