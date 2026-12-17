# gogoai — plan de développement

App locale de revue de parties de go : **chat avec Claude à gauche, goban à droite**.
Claude commente, pose des marques, joue des variantes et vérifie tout avec **KataGo en local**.
L'IA passe par **Claude Code (abonnement)**, sans clé API.

À donner à Claude Code tel quel, étape par étape.

---

## 1. Architecture

```
┌──────────── Navigateur (chromium --app, plein écran) ────────────┐
│  Chat (streaming)            │   Goban SVG + navigation + marques │
└──────────────┬───────────────┴──────────────┬────────────────────┘
               │ WebSocket                    │
┌──────────────▼──────────────────────────────▼────────────────────┐
│ Serveur Node/TypeScript (localhost:5173 front / :8787 back)        │
│  - état de session : partie, coup courant, variante, marques       │
│  - pont Claude : processus `claude` (stream-json in/out)           │
│  - pont KataGo : processus `katago analysis` (JSON lignes)         │
│  - import OGS, analyse de partie en tâche de fond, stats           │
│  - API HTTP interne /tool/* appelée par le serveur MCP             │
└──────────────┬──────────────────────────────┬────────────────────┘
               │ stdio                         │ HTTP localhost
        ┌──────▼──────┐                 ┌──────▼───────┐
        │ claude (CLI)│──── MCP stdio ──▶│ mcp-goban.ts │
        └─────────────┘                 └──────────────┘
```

Principe : **le serveur MCP est mince**. Il traduit chaque outil en appel HTTP vers le serveur, qui fait le vrai travail et pousse les changements au goban par WebSocket.

Stack proposée : Node 20+, TypeScript, Vite (front, sans framework lourd ou avec Preact), SVG fait main pour le goban, `@modelcontextprotocol/sdk` pour le MCP, `ws` pour le WebSocket.

---

## 2. Pont Claude Code

Un processus `claude` **par partie revue**, gardé ouvert :

```bash
claude -p \
  --input-format stream-json --output-format stream-json \
  --verbose --include-partial-messages \
  --mcp-config ./mcp.json --strict-mcp-config \
  --append-system-prompt-file ./coach.md \
  --allowedTools "mcp__goban__*" \
  --disallowedTools "Bash,Edit,Write,Read,WebFetch,WebSearch"
```

- **Ne pas utiliser `--bare`** : ce mode ignore la connexion à l'abonnement et exige une clé API.
- Lancer le processus depuis un **dossier dédié et vide** (pas le repo), pour ne pas charger un CLAUDE.md ou des hooks de projet.
- Envoyer chaque message utilisateur sur stdin, une ligne JSON : `{"type":"user","message":{"role":"user","content":"..."}}`.
- Lire stdout ligne à ligne : relayer les `stream_event` de type `text_delta` au chat, afficher discrètement les appels d'outils, repérer le message `result` (fin de tour, vérifier `is_error`).
- Gérer `system/api_retry` (afficher « limite atteinte, reprise à HH:MM » si `usage_limit`).
- Garder le `session_id` pour reprendre plus tard avec `--resume`.
- **À vérifier dans la doc au moment du dev** (les options évoluent) : https://code.claude.com/docs/en/headless et https://code.claude.com/docs/en/cli-reference

---

## 3. Pont KataGo

```bash
katago analysis -config analysis.cfg -model <reseau>.bin.gz
```

- Dans `analysis.cfg` : `reportAnalysisWinratesAs = BLACK` (tout en point de vue Noir, on convertit ensuite).
- Requête JSON par ligne : `id`, `moves` (`[["B","Q16"],["W","D4"]...]`), `initialStones` (handicap), `rules` (`japanese`), `komi`, `boardXSize/YSize`, `analyzeTurns`, `maxVisits`, `includeOwnership`, `includePolicy` si utile.
- Deux usages :
  - **Analyse de partie complète** en tâche de fond (tous les tours, ~200 à 500 visites), stockée en cache sur disque par id de partie.
  - **Analyse ponctuelle** pour une variante (1 000 à 2 000 visites), avec `includeOwnership: true`.
- Une file d'attente : jamais deux analyses lourdes en parallèle sur la même partie.

---

## 4. Import OGS

- Liste : `GET https://online-go.com/api/v1/players/{id}/games/?ordering=-ended&page_size=50`
- Partie : `GET https://online-go.com/api/v1/games/{id}/sgf` (le plus simple), sinon `/termination-api/game/{id}` (coups, `initial_state`, `initial_player`, `handicap`, `free_handicap_placement`, `komi`, `rules`, `removed`, `score`).
- Ignorer les parties annulées et trop courtes.
- On n'a **pas besoin** de l'analyse IA d'OGS : on refait tout avec KataGo.

Pièges notés pendant la revue manuelle :
- Coordonnées : lettres **sans I** (A…T), ligne 1 en bas. OGS donne x,y depuis le haut à gauche.
- Handicap libre : les premiers coups de Noir sont des pierres de handicap, ensuite **Blanc commence**.
- Passes codées `-1,-1`.
- Signe des scores : convertir systématiquement en « point de vue de bhbh ».

---

## 5. Stats calculées sans IA (le serveur, pas Claude)

Pour chaque coup de l'utilisateur, à partir de l'analyse complète :
- **perte** = avance avant − avance après (point de vue du joueur).
- **meilleur coup** et ses alternatives à moins de 2 points.
- **suivi** : coup à ≤ 4 cases du dernier coup adverse alors que le meilleur est à > 4 cases.
- **punition ratée** : l'adversaire vient de perdre ≥ 10 points et le coup suivant en perd ≥ 10 aussi.
- **point ignoré** : le même meilleur coup reste disponible plusieurs tours de suite.
- **phase** : 1-40, 41-100, 101-160, 161+.
- **statut de groupe** via l'ownership KataGo (moyenne sur les pierres du groupe) : vivant, mort, incertain. C'est l'outil qui aurait évité mes erreurs sur M18 et G13.

Sorties : liste des **moments clés** d'une partie (top pertes, en regroupant les séquences où le même point est ignoré), et bilan multi-parties.

---

## 6. Outils MCP (réponses courtes, toujours)

Règle : **jamais de JSON brut de KataGo** dans une réponse. Texte compact, 1 à 5 lignes.

| Outil | Entrée | Réponse type |
|---|---|---|
| `liste_parties` | n | `93442676 asta_ko B gagné +16.5 · 262 coups` (une ligne par partie) |
| `ouvrir_partie` | id | `ouverte · bhbh=Blanc · 262 coups · analyse 100%` |
| `moments_cles` | — | `84 E15 (-10, K5 ignoré 11×) · 118 K2 (-15, F16) …` |
| `aller_au_coup` | n | `coup 124 · trait Noir · dernier G11 · avance bhbh +62` |
| `position_texte` | zone? | grille 19×19 en `.XO`, ou un quart de goban |
| `marquer` | liste `{point, type: lettre|triangle|carré|croix|cercle, texte?}` | `ok` |
| `effacer_marques` | — | `ok` |
| `jouer_variante` | coups, `numeroter` | `variante posée · 5 coups · capture 4 en K12` |
| `analyser` | — (position affichée) | `meilleur L19 +62 · M19 -2 · J19 -7 · suite L19 C9 D9` |
| `evaluer_coup` | point | `H10 : -24 vs L19 · réponse attendue M19` |
| `statut_groupe` | point | `K12-L12 (Blanc) : mort · 2 libertés K13 L13` |
| `libertes` | point | `M18 : 2 libertés (N18, M19)` |
| `stats_joueur` | parties? | bilan compact de la section 5 |
| `etat_utilisateur` | — | dernier clic, variante jouée par l'utilisateur |

Les clics de l'utilisateur sur le goban sont aussi joints automatiquement au message suivant : `[goban: coup 124 + N H10, B M19]`.

---

## 7. Prompt du coach (`coach.md`)

À écrire en français, court. Points essentiels :
- Tu es un coach de go pour un joueur ~12 kyu (bhbh sur OGS). Tu parles français, simplement.
- **Ne jamais affirmer une lecture sans `evaluer_coup`, `statut_groupe` ou `libertes`.** Si l'outil contredit ton intuition, dis-le.
- Montre toujours sur le goban ce dont tu parles : marques et variantes numérotées, puis explique.
- Une idée à retenir par position, formulée en règle simple.
- Thèmes prioritaires du joueur : **statut des groupes** (mort / vivant / à régler), **faux yeux**, **coupes qui construisent**, **vrai sente** (« s'il m'ignore, je gagne combien ? »), ne pas suivre l'adversaire.
- Pose une question avant de donner la réponse quand c'est utile. Le joueur conteste souvent, et à raison : vérifie avant de maintenir.

---

## 8. Interface

- Deux colonnes, chat à gauche (~35 %), goban à droite qui prend **toute la hauteur**.
- Goban SVG : pierres, dernier coup, marques, numéros de variante, coordonnées. Mode « essai » où l'utilisateur pose des coups.
- Barre de coups : ⏮ ◀ ▶ ⏭, numéro, retour à la partie.
- Courbe d'avance cliquable sous le goban (aller au coup).
- Liste des parties et moments clés dans un panneau repliable.
- Lancement : `chromium --app=http://localhost:5173` (pas de barre d'adresse), F11 pour le plein écran.

---

## 9. Économie de l'abonnement

- Le serveur calcule (stats, moments clés, statuts), Claude **commente**.
- Réponses d'outils compactes (section 6).
- Pas de captures d'écran envoyées à Claude : la position est du texte.
- Une session `claude` par partie, fermée à la fin.
- Option : choisir un modèle plus léger pour les tâches simples (à tester).

---

## 10. Étapes

1. **Goban seul** : charger un SGF, naviguer, poser des marques, jouer une variante. Tests de captures et de ko.
2. **KataGo** : processus, requête, analyse complète d'une partie en cache, courbe d'avance.
3. **Import OGS** + liste des parties.
4. **Stats et moments clés** (section 5), testés sur 93439583 et 93442676 (résultats attendus : 143-151 G9/H8 ignoré, 84-104 K5 ignoré, 118-141 F16 ignoré).
5. **Serveur MCP** + API interne, testables à la main avec `claude` dans un terminal.
6. **Pont Claude** stream-json + chat en streaming dans l'interface.
7. **Clics utilisateur → contexte du message**, mode essai.
8. **Exos** : générer des problèmes depuis les moments clés (« répondre là ou ailleurs », « mort, vivant ou à régler ? », trouver le coup).
9. Finitions : reprise de session, gestion des limites d'usage, raccourci de lancement KDE.
