# <img src="docs/icon.png" width="48" align="top" alt=""> gogoai

[English](README.md) · Français · [Site](https://bachy.github.io/gogoai/?lang=fr)

Revue de parties de go en local : **chat avec deux coaches à gauche, arbre des variantes au milieu, goban à droite**.
Les coaches, **Claude** et **Vibe** (Mistral), commentent, posent des marques, jouent des variantes et vérifient tout
avec **KataGo en local**. Les deux passent par leur CLI et un abonnement (Claude Code, Mistral Vibe), sans clé API.

![Le coach montre un moment clé : le meilleur coup, avec les groupes marqués](docs/review.webp)

Le coach montre **un moment à la fois** : il affiche la position, marque les pierres dont il parle, montre le bon coup
et l'explique, sans devinettes. Chaque lecture est vérifiée par un outil (KataGo, libertés, statut des groupes).

Chaque variante est **enregistrée dans l'arbre de la partie** avec une étiquette stable (V2, V2a…).
Le coach les cite dans le chat ; un clic réaffiche la position exacte, même longtemps après.

Sous le chat : joueurs, coup courant, navigation, mode essai et **courbe d'avance** cliquable.
En haut, trois onglets : la conversation de la partie, la **conversation générale** sur toutes les parties, et la
liste des **parties**. KataGo analyse en fond toutes les parties 19×19, des plus récentes aux plus anciennes, et les
nouvelles parties OGS arrivent seules. La liste donne aussi les **moments clés** de la partie affichée, calculés par
le serveur (pertes, points ignorés plusieurs tours de suite).

![Onglet Parties : toutes les parties OGS, état de l'analyse KataGo et moments clés](docs/games.webp)

## Lancer

```bash
bin/gogoai              # serveur + fenêtre Chromium (fermer la fenêtre arrête le serveur)
```

Raccourci dans le menu : `scripts/install-desktop.sh`.

## Installation

Prérequis : Linux (seul système testé), Node 20.11+, `katago` (≥ 1.13, backend CUDA ou OpenCL), Chromium ou Chrome (facultatif), Claude Code connecté à un abonnement.
Pour le second coach : Mistral Vibe (≥ 3.2) connecté (`vibe --setup`) ; sans lui, seul `@vibe` échoue.

```bash
git clone https://github.com/bachy/gogoai.git
cd gogoai
npm install
scripts/get-network.sh      # réseau KataGo b18, 98 Mo (d'autres : https://katagotraining.org/networks/)
```

Au premier lancement, les réglages s'ouvrent : indiquer son pseudo OGS et vérifier que KataGo est trouvé.

Développement :

```bash
npm run dev                  # serveur (tsx watch, port 8787) + Vite (port 5173, proxy /ws)
scripts/server.sh start|stop|restart   # serveur seul en arrière-plan (log : data/server.log)
npm test                     # tests (coordonnées, SGF, règles, arbre des variantes, démonstrations, stats, joseki, formes)
npm run typecheck
```

## Utilisation

- **Onglets** en haut à gauche : « Partie … » (conversation de la partie), « Générale » (conversation sur toutes
  les parties) et « Parties » (la liste, qui prend la place du chat et de l'arbre ; Échap pour en sortir). 🗑 efface
  la conversation de l'onglet. À droite, l'indicateur KataGo (parties analysées, jauge, partie en cours) ouvre la liste.
- **Parties** : toutes tes parties OGS, de la plus récente à la plus ancienne, filtrables par adversaire, date
  ou id, ou ouverture d'une autre partie par id/lien. Les moments clés de la partie affichée sont en tête de liste.
  Ouvrir une partie pas encore analysée lance son analyse KataGo (≈ 10 min pour 260 coups, en cache ensuite) ;
  la courbe d'avance se remplit au fur et à mesure, les moments clés apparaissent à la fin.
  Demande alors la revue au coach ; avec le réglage **Revue automatique** (désactivé par défaut), il la commence tout
  seul, sauf si la conversation sur cette partie a déjà commencé.
- **Analyse de fond de toutes les parties** : KataGo analyse une à une toutes tes parties 19×19 (assez
  longues), des plus récentes aux plus anciennes, ouvertes ou non. Le serveur relève les nouvelles parties OGS au
  démarrage puis toutes les 10 minutes (↻ pour le faire tout de suite) ; une nouvelle partie passe devant les autres,
  l'analyse en cours lui cède la place et reprendra là où elle s'était arrêtée. Dans la liste : ✓ analysée,
  pourcentage en cours, · en attente, – hors champ (autre taille, trop courte). **Pause** (onglet Parties) arrête l'analyse de fond
  (gardé au redémarrage) ; les réglages ⚙ la coupent séparément pour les nouvelles et les anciennes parties ; la partie affichée, elle, s'analyse toujours. Index dans `data/library.json`.
- **Conversation générale** (onglet « Générale ») : une conversation sur l'ensemble des parties, liée à aucune. On y
  ouvre des parties sans la quitter ; l'onglet « Partie … » mène à la conversation de la partie affichée.
- **Références vers d'autres parties** : le coach écrit « CoenLoss coup 37 » ou « CoenLoss V4.1 » (étiquette = nom de
  l'adversaire, plus la date s'il revient). Un clic ouvre cette partie à cette position sans changer de conversation.
  Un « coup 37 » sans étiquette vise la partie affichée à la fin du message.
- **Mémoire du joueur** : `data/player-memory.md`, partagée par toutes les conversations et les deux coaches, jointe
  à leurs consignes. Le coach y note les constats établis (outils `remember`, `forget`) ; le fichier se corrige à la main.
- **Deux coaches** : `@claude …` ou `@vibe …` (aussi `@mistral`) choisit le coach, `@tous` fait répondre Claude
  puis Vibe. Sans `@`, le message va au dernier coach interpellé. La pastille au-dessus du champ montre le
  destinataire ; un clic passe de Claude à Vibe puis aux deux. Taper `@` propose les coaches (↑ ↓, Tab ou Entrée).
  Chaque coach reçoit avant ton message ce qui s'est dit sans lui (tes messages, les réponses et les outils
  de l'autre). Il peut donc donner son avis sur une variante de l'autre (« @vibe tu en penses quoi ? »).
  Un seul répond à la fois. Vibe est plus lent : 2 à 3 minutes pour une revue, contre quelques secondes pour Claude.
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
- **Joseki** : « où est-ce que je sors du joseki ? » Le coach compare chaque coin à la base de joseki d'OGS
  ([Joseki Explorer](https://online-go.com/joseki)) : coups reconnus et leur catégorie (idéal, bon, erreur, piège),
  premier coup hors base, suites proposées, commentaire de la base. Tenuki compris, les huit orientations d'un coin
  sont reconnues. Réponses de la base en cache dans `data/oje/`.
- **Un coach qui a des idées** (réglage « Créativité du coach ») : *classique*, il explique les coups de KataGo ;
  *inventif* (par défaut), il part de ses propres idées, les teste en silence, puis montre la plus parlante ; *audacieux*,
  il en teste plus et accepte qu'elles coûtent jusqu'à 5 points environ. Le coût est toujours annoncé. Dans l'arbre, ses
  idées portent une étoile et sont en violet. « Montre-moi autre chose » demande une autre idée, quel que soit le réglage.
- **Style** : chaque coach peut avoir ses goûts (bâtisseur, attaquant, léger). Avec deux styles différents, `@tous` donne
  deux points de vue sur la même position.
- **Coups surprenants** : « y a-t-il un beau coup dans cette partie ? » Le coach cherche les coups que le réseau juge peu
  naturels au premier regard, mais que la recherche trouve bons (10 à 40 s).
- **Échelles et formes**, calculées exactement, sans IA : le coach lit une échelle coup par coup (suite, casse-échelle,
  fuite par capture ; pas les filets) et nomme les formes d'un groupe : espaces d'œil (trois en ligne, carré de quatre,
  cinq massif, six du lapin…) avec leur point vital, vrais et faux yeux, points de coupe, triangles vides.
- **Clic sur le goban** : montre un point au coach (joint au message suivant).
- **Essai** : un clic pose une pierre (dans l'arbre) ; « Annuler un coup », « Retour à la partie », Échap.
- Chaque message au coach est précédé d'une ligne `[goban: game … · move … · V2.3 … · point shown …]`.
- **Stop** interrompt la réponse (et le second coach d'un `@tous`) ; la conversation reprend ensuite (`--resume`).
  Une conversation par partie, plus la conversation générale, avec une session par coach.

## Architecture

```
Navigateur (Preact + Shudan) ──WebSocket /ws──┐
                                              ▼
              server/main.ts : lance app.ts, et le relance après un réglage
              server/app.ts (Node, 127.0.0.1:8787)
               ├─ config.ts, settings.ts   réglages : lecture, validation, enregistrement
               ├─ prompt.ts    consignes des coaches (prompts/*.md) remplies d'après les réglages
               ├─ session.ts   partie, position affichée, essais, marques → vue poussée au navigateur
               ├─ overlay.ts   avis de KataGo affiché sur le goban
               ├─ tree.ts      arbre des variantes, étiquettes, enregistrement
               ├─ demo.ts      tentatives et réfutations pour un groupe
               ├─ katago.ts    `katago analysis` (JSON lignes) ; analyse ponctuelle prioritaire :
               │               elle interrompt l'analyse de fond, qui reprend ensuite
               ├─ analysis.ts  analyse complète par paquets de 8 tours, cache data/analysis/
               ├─ stats.ts     pertes, suivis, punitions ratées, points ignorés, moments clés
               ├─ ogs.ts       liste des parties + SGF (cache data/sgf/)
               ├─ library.ts   index des parties, étiquettes, analyse de fond, relevé OGS (data/library.json)
               ├─ memory.ts    mémoire du joueur (data/player-memory.md)
               ├─ tools.ts     outils du coach (réponses courtes, en anglais) ; `game` + `at_move` : lecture
               │               d'une autre partie sans toucher au goban
               ├─ ideas.ts     bilan d'une idée essayée en silence, coups surprenants
               ├─ joseki.ts    base de joseki d'OGS : séquence d'un coin, orientations, cache data/oje/
               ├─ shapes.ts    échelles, espaces d'œil, faux yeux, coupes, triangles vides
               ├─ mcp.ts       serveur MCP HTTP intégré (/mcp, jeton Bearer)
               ├─ route.ts     (shared/) destinataires des @, échanges manqués par chaque coach
               ├─ bridge.ts    interface commune des deux ponts
               ├─ claude.ts    `claude -p` stream-json, un processus par partie
               └─ vibe.ts      `vibe -p --output streaming`, un processus par message, `--resume`
```

Le processus `claude` est isolé de la configuration de l'utilisateur :
`--setting-sources ''` (ni CLAUDE.md, ni hooks, ni plugins), `--tools ''` (aucun outil intégré),
`--strict-mcp-config` + seulement `mcp__goban__*`, `--permission-mode dontAsk`, dossier de travail vide
`data/claude-cwd/`. Prompt du coach : `prompts/coach.md`, plus `prompts/creative.md` hors du mode classique
(`{{#classic}}…{{/classic}}` et `{{#creative}}…{{/creative}}` : passages propres à un mode).

Vibe tourne avec un `VIBE_HOME` dédié, `data/vibe-home/`, réécrit à chaque démarrage (le jeton MCP change) :
seul le serveur MCP `goban` y est déclaré, ta config `~/.vibe` n'est pas lue. L'authentification passe par le
trousseau système. Options : `--enabled-tools 'goban_*'` (les outils s'appellent `mcp_goban.xxx`, mais c'est ce
motif qui les retient), `--auto-approve`, `--system-prompt-file` (`prompts/coach.md` + `prompts/coach-vibe.md`, consignes
propres à Vibe), dossier de travail vide `data/vibe-cwd/`. Le flux n'est pas lettre par lettre : le texte
arrive par paragraphe. Vibe laisse des journaux en lecture seule dans `data/vibe-home/logs/`.

Les sessions sont rangées dans `data/sessions.json` : `<partie>` pour Claude, `vibe:<partie>` pour Vibe
(`general` et `vibe:general` pour la conversation générale).
Chaque élément du chat (`data/chats/`) porte son auteur (`who`) ou ses destinataires (`to`) ; l'historique
d'avant les deux coaches est attribué à Claude.

## Langues

L'interface est en anglais (par défaut) ou en français, au choix dans les réglages ; les coaches répondent dans la même
langue. Leurs consignes et leurs outils restent en anglais. Pour ajouter une langue : traduire une copie de
`shared/locales/en.ts`, l'inscrire dans `LOCALES` (`shared/i18n.ts`), lancer `npm test`.

## Configuration

Le bouton ⚙ règle l'essentiel : langue, compte OGS, niveau et thèmes à travailler, programme, réseau et visites de KataGo,
coaches. L'interface écrit dans `config.local.json` ; les réglages marqués ⟳ relancent le serveur.

Valeurs par défaut dans `server/config.ts`, surchargées par `config.json`, `config.local.json`, puis le fichier
désigné par `GOGOAI_CONFIG` (instance de test). `GOGOAI_NO_LIBRARY=1` coupe le relevé OGS et l'analyse de fond.

| clé | défaut | rôle |
|---|---|---|
| `language` | en | langue de l'interface et des coaches |
| `ogsUser` / `ogsId` | vides | joueur OGS (l'id est trouvé quand on enregistre le pseudo dans l'interface) |
| `player.level` / `player.focus` | vides | niveau et thèmes à travailler, donnés au coach |
| `player.creativity` | inventive | `classic`, `inventive` ou `bold` |
| `claude.style` / `vibe.style` | free | goûts du coach : `free`, `builder`, `attacker` ou `light` |
| `port` | 8787 | port local du serveur |
| `katago.bin` / `katago.config` | `katago` / `katago/analysis.cfg` | programme et configuration |
| `katago.model` | `katago/b18.bin.gz` | réseau |
| `katago.fullVisits` | 100 | visites par tour, analyse de fond |
| `katago.pointVisits` | 500 | visites, analyse ponctuelle (≈ 8 s) |
| `katago.tryVisits` | 120 | visites par coup, essais silencieux du coach |
| `katago.demoVisits` / `demoSeconds` | 120 / 45 | démonstration de statut : visites par position, durée maximale |
| `library.size` | 19 | analyse de fond : taille de goban retenue |
| `library.pollMinutes` | 10 | relevé des nouvelles parties OGS (0 : jamais) |
| `library.analyseNew` / `analyseOld` | true / true | analyse de fond des parties arrivées depuis le premier relevé OGS / de celles qui existaient déjà |
| `coach` | claude | coach par défaut : premier message sans `@`, revue automatique |
| `autoReview` | false | le coach commence la revue tout seul quand la partie ouverte est analysée |
| `claude.model` | opus | modèle de Claude |
| `vibe.model` | mistral-5-0-flash | modèle de Vibe |
| `vibe.maxTurns` / `timeLimit` | 40 / 600 | par message : tours (appels d'outils compris), secondes |

## Mesures de KataGo (18/12/2026)

- GTX 1660 Ti Max-Q (6 Go, plafonnée à 35 W) : **le FP16 donne des NaN** → `useFP16 = false` dans
  `katago/analysis.cfg`. OpenCL (binaire KaTrain) : échec `CL_OUT_OF_RESOURCES`.
- Débit mesuré avec `b18` en FP32 : **≈ 65 visites/s** ; un réseau `b40` serait
  environ 4 fois plus lent.
- Seuils des stats (`THRESH` dans `server/stats.ts`) réglés sur les parties 93442676 et 93439583 : on retrouve
  72-104 K5 ignoré, 110-146 F16 ignoré et 141-151 G9/H8 ignoré (attendus du plan : 84-104, 118-141, 143-151).
  Tests dans `test/stats.test.ts`, analyses figées dans `test/fixtures/`. À 100 visites, KataGo rate parfois
  un point un tour donné : une séquence tolère un tour manquant (`ignoreMaxGap`).

## Licence et crédits

gogoai est un logiciel libre sous [GNU GPL version 3](LICENSE).

Apparence du goban (fond « Plain », pierres noires « Night », blanches « Plain », ombre) : reprise de la bibliothèque
[goban](https://github.com/online-go/goban) d'Online-Go.com, licence Apache 2.0, ainsi que les seuils de qualité des coups. `web/stone-black.png` est un rendu de
leur formule (texte de la licence : `licences/goban-apache-2.0.txt`), `web/stone-white.svg` et les ombres de `web/style.css` sont adaptés de leurs définitions.

## Scripts

- `scripts/mcp-call.sh outil '{"arg":…}'` : appelle un outil MCP du serveur en marche.
- `scripts/ws-chat.ts "message" [idPartie] [coup]` : envoie un message au coach et affiche le flux
  (`@vibe …` pour l'autre coach).
- `scripts/moments.ts <id>` : stats et moments clés d'une partie de test analysée.
- `scripts/analyze-fixtures.ts` : analyse les parties de test.
- `scripts/shot.ts sortie.png ["js"] [attente]` : capture de l'interface (Chromium headless, CDP).
- `GOGOAI_DATA=/tmp/demo GOGOAI_PORT=8788` (et `GOGOAI_DIST` pour un build à part) : instance séparée,
  utilisée pour les captures du README sans toucher à la vraie conversation.
