# Installation de CHAD

## Compatibilité

CHAD est distribué comme un exécutable autonome : le paquet Debian contient le
binaire compilé et ne demande ni Python ni Bun sur la machine cible.

Les paquets publiés sont **spécifiques à l'architecture** : `amd64` et `arm64`.
Ce sont les deux seules architectures officiellement supportées.

```bash
dpkg --print-architecture
```

- `amd64` ou `arm64` : utilise le [dépôt APT signé](#debian--ubuntu--dépôt-apt-signé-amd64-arm64),
  ou le [paquet Debian direct](#paquet-debian-direct--solution-de-secours).
- Une autre architecture (`i386`, `armhf`, …) : CHAD n'est pas publié pour
  cette architecture, et le compilateur ne cible pas ces processeurs. Ces
  architectures ne sont pas supportées.

## Debian / Ubuntu — dépôt APT signé (amd64, arm64)

C'est la méthode à privilégier sur les systèmes `amd64` lorsque le paquet apparaît bien dans l'index APT. Elle permet de recevoir les mises à jour avec le gestionnaire de paquets.

### 1. Importer la clé et ajouter le dépôt

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://sudomarc.github.io/CHAD/apt/KEY.asc \
  | sudo gpg --dearmor --yes -o /usr/share/keyrings/chad-archive-keyring.gpg

echo "deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/chad-archive-keyring.gpg] https://sudomarc.github.io/CHAD/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/chad.list
```

### 2. Actualiser et vérifier que le paquet est indexé

```bash
sudo apt update
apt-cache policy chad
```

**Avant d'installer, vérifie que `apt-cache policy chad` affiche une version dans `Candidate`.** Le message `Hit: ... CHAD ... InRelease` confirme seulement que les métadonnées signées du dépôt ont été récupérées ; il ne prouve pas que l'index des paquets a été chargé.

Si `Candidate: (none)` apparaît, ne répète pas simplement `sudo apt install chad`. Suis la section [Dépannage](#depannage) ou utilise le paquet Debian direct.

### 3. Installer et mettre à jour

```bash
sudo apt install chad
chad --version
```

Pour mettre à jour :

```bash
sudo apt update
sudo apt upgrade chad
```

Pour désinstaller :

```bash
sudo apt remove chad
```

## Paquet Debian direct — solution de secours

Utilise cette méthode si APT ne présente aucune version candidate pour CHAD.

1. Ouvre le [site officiel d'installation](https://sudomarc.github.io/CHAD/) et
   utilise le lien du paquet de **ton** architecture : le site affiche les
   fichiers exacts. Attention, la version d'un paquet Debian n'est pas la
   version SemVer affichée : une préversion comme `0.2.0-dev` est publiée sous
   le nom `0.2.0~dev`. Le site affiche la version Debian du fichier à
   télécharger.
2. Remplace `0.2.0` ci-dessous par la version Debian affichée sur le site,
   puis télécharge et installe le paquet :

```bash
DEB_VERSION="0.2.0"                   # version Debian, par exemple 0.2.0~dev
ARCH="$(dpkg --print-architecture)"   # amd64 ou arm64
curl -fLO "https://sudomarc.github.io/CHAD/downloads/chad_${DEB_VERSION}_${ARCH}.deb"
sudo apt install "./chad_${DEB_VERSION}_${ARCH}.deb"
```

3. Vérifie l'installation :

```bash
chad --version
chad --help
```

APT résout les dépendances du fichier local à partir des dépôts Debian configurés. Cette méthode **n'ajoute pas** le dépôt APT de CHAD : pour mettre à jour CHAD, télécharge et installe le nouveau fichier `.deb` publié sur le site.

## Installation depuis les sources

Utilise cette méthode pour installer la version présente sur Git. Elle
nécessite [Bun](https://bun.sh) (le compilateur et le runtime de CHAD) et
Node.js 22 pour l'outillage.

```bash
git clone https://github.com/sudomarc/CHAD.git
cd CHAD
npm ci                 # installe les versions exactes du lockfile
bun run build          # produit l'exécutable autonome ./chad
```

Le binaire est alors dans le répertoire courant. Pour l'utiliser, soit
appelle-le avec son chemin, soit installe-le dans un répertoire du `PATH` :

```bash
sudo install -m 0755 chad /usr/local/bin/chad
chad --version
```

L'exécutable compilé est autonome : il n'a besoin ni de Python, ni de Bun, ni
de Node.js sur la machine où il est installé.

## Premières commandes

```bash
chad --version
chad --help
chad tui
```

Dans la TUI, utilise :

- `/provider` : ouvre la liste interactive des fournisseurs disponibles. La liste indique le fournisseur courant et l'origine de la clé de chacun : l'environnement, le fichier enregistré, ou aucune.
- `/provider nvidia`, `/provider openai`, `/provider google` ou `/provider anthropic` : sélectionne directement un fournisseur.
- `/models` : parcourt le catalogue du fournisseur courant et affiche le nom de chaque modèle et sa catégorie de prix (`FREE`, `PAID`, `UNKNOWN`).
- `/model <id>` : fixe le modèle manuellement.
- `/session` : liste les sessions enregistrées, puis les tâches de la session choisie, et restaure une conversation. Les appels d'outils enregistrés ne sont jamais rejoués.
- `/cd <chemin>` : change le répertoire de travail des outils. Le chemin est résolu puis canonisé : un lien symbolique est suivi.
- `/config` : affiche la configuration effective (fournisseur, modèle, limites, espace de travail, chemin du fichier de configuration). Aucun secret n'est affiché.
- `/status`, `/clear`, `/help`, `/exit` : état du runtime, effacement de la conversation, aide et quitter.

Les prix viennent de Models.dev (USD par million de tokens). Un prix nul est un tarif de référence à zéro, pas une garantie d'accès illimité ou de disponibilité sur ton compte. Les modèles sans prix publié apparaissent comme « tarif inconnu ». L'accès gratuit NVIDIA reste un accès d'essai/prototypage avec limites et conditions de production.

Le fournisseur et le modèle sélectionnés sont écrits dans `chad.toml` pour les prochains `chad run`. La TUI exécute l'agent : les tours sont envoyés au fournisseur choisi et les appels d'outils demandent une permission.

## Les changements de fichiers dans l'interface

Quand l'agent écrit ou modifie un fichier, la TUI montre le changement sous
la ligne de l'appel d'outil : le nombre de lignes ajoutées et supprimées.
`Ctrl+D` ouvre le diff unifié, avec les lignes modifiées et le contexte
autour ; `Ctrl+D` le referme.

```
diff: src/index.ts · +2 -1 (ctrl+d to open)
@@ -12,4 +12,5 @@
 export function main() {
-  run();
+  await run();
+  report();
 }
```

Un diff trop long est coupé : la vue indique le nombre de lignes laissées de
côté, et le contenu du fichier est lui-même coupé au-delà d'une certaine
taille, avec un marqueur explicite. Le diff n'est pas envoyé au modèle :
pour `write`, `edit` et `multi_edit`, la conversation ne porte que le résumé
de l'appel d'outil. L'outil `read`, lui, renvoie le contenu du fichier au
modèle — c'est son rôle.

Sans fournisseur explicitement configuré, CHAD utilise son fournisseur fictif déterministe de test. Pour appeler un vrai modèle, choisis le fournisseur dans la TUI ou configure un fournisseur dans `chad.toml`, puis fournis la clé API. Ne committe jamais une clé API et ne la partage pas dans un dépôt ou un journal.

## Ta clé API dans l'interface

Quand tu sélectionnes un fournisseur qui n'a pas encore de clé, la TUI te demande la clé :

1. `/provider` ouvre la liste interactive des fournisseurs.
2. Tu choisis le fournisseur (par exemple `openai`).
3. Si aucune clé n'est disponible, la TUI affiche une invite masquée : la clé n'est jamais affichée à l'écran.
4. `Entrée` enregistre la clé, `Échap` annule.

La clé est écrite dans le fichier de configuration de l'utilisateur, **en dehors de tout dépôt** :

```
~/.config/chad/credentials.json
```

Le fichier est créé avec le mode `0600` (son répertoire avec `0700`) : seul ton compte peut le lire. La variable d'environnement du fournisseur (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY`, `NVIDIA_API_KEY`, `LAPISLLM_API_KEY`) garde la priorité sur la clé enregistrée, ce qui permet de la remplacer pour une seule exécution. La clé n'est jamais écrite dans `chad.toml`, ni dans l'historique d'une session, ni dans un journal.

La clé enregistrée est utilisée par la TUI et par `chad run`.

## Les sessions dans l'interface

Chaque tour de la TUI est enregistré dans la base des sessions, comme les
tours de `chad run` : la commande `chad session list` les retrouve.

`/session` ouvre la liste des sessions, puis la liste des tâches de la session
choisie. Une tâche restaurée replace sa conversation dans le transcript et
devient l'historique du tour suivant. La tâche est marquée comme restaurée ;
les appels d'outils qu'elle contient sont de l'histoire : ils ne sont jamais
relancés.

L'enregistrement est protégé par un fichier de verrou : deux instances qui
enregistrent une clé en même temps conservent les deux clés. Si le fichier est
abîmé, l'interface affiche le chemin du fichier et te demande de le
réparer ou de le supprimer — le message n'affiche jamais son contenu, car il
peut contenir la clé.

### Où sont les sessions, et comment les supprimer

La base des sessions est un fichier SQLite : `.chad/sessions.db`, dans le
répertoire courant du processus. Elle contient les tâches, les messages et
les résultats des appels d'outils ; les événements du runtime y ont leur
place aussi.

Le chemin est résolu depuis le répertoire courant, et non depuis le
workspace : `chad --workspace /chemin/B run ...` lancé depuis `/chemin/A`
écrit dans `/chemin/A/.chad/sessions.db`. Le chemin exact de la base
ouverte est affiché par `/config` : c'est ce chemin qu'il faut effacer.

Rien n'y est chiffré : le fichier est une base SQLite ordinaire, il est donc
aussi lisible par les autres outils du poste. Les valeurs qui ressemblent à
un secret (une clé nommée, un jeton, un mot de passe) sont remplacées par
`[REDACTED]` avant d'être écrites, mais le reste de la conversation est
écrit tel quel.

La base n'est jamais purgée automatiquement. Pour effacer l'historique :

```bash
chad session delete <id> --yes   # une session et ses tâches
rm -rf .chad                     # toutes les sessions du répertoire courant
```

Ferme les processus CHAD qui utilisent la base avant ces commandes, et
relance-les ensuite : une interface ouverte garde l'identifiant de sa
session, et une base supprimée pendant qu'elle est ouverte fait échouer les
enregistrements qui suivent.

Le dossier `.chad` est un état local : il ne doit pas être committe. Le dépôt
de CHAD l'ignore déjà (`.chad/*.db`).

## Configuration d'un fournisseur

Exemple de fichier `chad.toml` placé à la racine du workspace :

```toml
[chad]
provider = "openai"
model = "MODEL_ID"
```

Définis ensuite la variable d'environnement correspondant au fournisseur. Pour NVIDIA NIM (API Catalog), utilise :

```toml
[chad]
provider = "nvidia"
model = "nvidia/nemotron-3.5-lightning-30b-a3b"
```

Dans le terminal où tu lances CHAD, définis la clé sans la placer dans `chad.toml` :

```bash
read -rsp "NVIDIA API key: " NVIDIA_API_KEY
echo
export NVIDIA_API_KEY
chad run "Inspecte ce dépôt et résume son architecture"
```

La clé reste dans l'environnement de ce terminal. Ne la committe pas et ne la partage pas dans un dépôt ou un journal. Le modèle ci-dessus est un exemple : vérifie son identifiant et sa disponibilité dans le catalogue NVIDIA.

Pour OpenAI, Anthropic, Gemini ou LapisLLM, utilise respectivement `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY` ou `LAPISLLM_API_KEY`. Le nom du modèle dépend du fournisseur et de ton compte.

La variable d'environnement et la clé enregistrée dans `~/.config/chad/credentials.json` sont toutes les deux lues par `chad run` et par `chad tui`. La variable d'environnement garde la priorité.

## Dépannage

### `Unable to locate package chad`

Un dépôt peut répondre avec `InRelease` sans que le paquet soit présent dans l'index APT utilisable par ta machine.

Commence par vérifier :

```bash
dpkg --print-architecture
apt-cache policy chad
grep -Rns 'sudomarc.github.io/CHAD' \
  /etc/apt/sources.list /etc/apt/sources.list.d/ 2>/dev/null
```

- Si l'architecture native n'est ni `amd64` ni `arm64`, CHAD n'est pas publié
  pour elle : compile l'exécutable depuis les sources avec
  [Bun](#installation-depuis-les-sources).
- Si l'architecture est supportée mais que `Candidate` vaut `(none)`, force le renouvellement des seuls index CHAD puis vérifie à nouveau :

```bash
sudo rm -f /var/lib/apt/lists/*sudomarc.github.io*CHAD*
sudo apt update
apt-cache policy chad
```

- Si `Candidate` reste à `(none)`, installe le fichier `.deb` depuis le [site officiel](https://sudomarc.github.io/CHAD/). Le dépôt APT doit être corrigé côté publication ; ne désactive pas `apt-secure`.

Les erreurs provenant d'un autre dépôt (par exemple un dépôt tiers inaccessible) sont distinctes du dépôt CHAD. Ne les confonds pas avec une erreur de signature ou d'index CHAD.

### Autres problèmes

- **L'exécutable ne se lance pas :** le paquet Debian contient un binaire natif pour `amd64` ou `arm64` uniquement. Vérifie ton architecture avec `dpkg --print-architecture` et que le paquet installé est bien celui de CHAD (`chad --version`).
- **Signature APT invalide :** vérifie que la clé `KEY.asc` provient du site officiel et que l'horloge système est correcte.
- **Commande `chad tui` indisponible :** le paquet Debian contient l'exécutable TypeScript complet, l'interface terminale est incluse. Vérifie que le paquet installé est bien celui de CHAD (`chad --version`).
- **Le modèle ne répond pas comme attendu :** vérifie le fournisseur, l'identifiant du modèle et la variable d'environnement de la clé API.

Ne désactive jamais la vérification des signatures, n'utilise pas `trusted=yes` et n'ajoute pas de dépôt non signé.

## Publication du dépôt APT (mainteneurs)

Le workflow GitHub Actions construit le paquet Debian et le site. Il publie le dépôt APT uniquement si les secrets suivants sont disponibles :

- `CHAD_APT_GPG_PRIVATE_KEY` : clé privée ASCII-armored dédiée à la signature de l'archive.
- `CHAD_APT_GPG_PASSPHRASE` : facultatif, si la clé privée est protégée par une phrase secrète.

La clé privée ne doit jamais être committée ni affichée dans les logs. La clé publique exportée devient `apt/KEY.asc` sur GitHub Pages.

Dans les paramètres du dépôt, configure GitHub Pages avec **Source: GitHub Actions**.
