# Installation de CHAD

## Compatibilité

CHAD nécessite Python 3.11 ou supérieur. Le paquet Debian est architecture indépendante (`Architecture: all`) et utilise l'interpréteur système `/usr/bin/python3`.

Le dépôt APT actuellement publié ne fournit qu'un index **amd64**. Vérifie ton architecture et ta version de Python :

```bash
dpkg --print-architecture
python3 --version
```

- `amd64` : tu peux utiliser le dépôt APT signé si APT voit une version candidate de `chad`.
- `i386` ou une autre architecture : utilise le paquet Debian direct, sous réserve d'avoir Python 3.11+.

## Debian / Ubuntu — dépôt APT signé (amd64)

C'est la méthode à privilégier sur les systèmes `amd64` lorsque le paquet apparaît bien dans l'index APT. Elle permet de recevoir les mises à jour avec le gestionnaire de paquets.

### 1. Importer la clé et ajouter le dépôt

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://sudomarc.github.io/CHAD/apt/KEY.asc \
  | sudo gpg --dearmor --yes -o /usr/share/keyrings/chad-archive-keyring.gpg

echo "deb [arch=amd64 signed-by=/usr/share/keyrings/chad-archive-keyring.gpg] https://sudomarc.github.io/CHAD/apt stable main" \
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

Utilise cette méthode si ton architecture n'est pas `amd64`, ou si APT ne présente aucune version candidate pour CHAD.

1. Ouvre le [site officiel d'installation](https://sudomarc.github.io/CHAD/) et relève la version affichée.
2. Remplace `0.1.3` ci-dessous par cette version, puis télécharge et installe le paquet :

```bash
VERSION="0.1.3"
curl -fLO "https://sudomarc.github.io/CHAD/downloads/chad_${VERSION}_all.deb"
sudo apt install "./chad_${VERSION}_all.deb"
```

3. Vérifie l'installation :

```bash
chad --version
chad --help
```

APT résout les dépendances du fichier local à partir des dépôts Debian configurés. Cette méthode **n'ajoute pas** le dépôt APT de CHAD : pour mettre à jour CHAD, télécharge et installe le nouveau fichier `.deb` publié sur le site.

## Installation depuis les sources avec pipx

Utilise cette méthode pour installer la version présente sur Git et isoler CHAD dans son propre environnement Python. Elle nécessite Python 3.11+.

```bash
sudo apt update
sudo apt install pipx python3-venv git
pipx ensurepath
pipx install git+https://github.com/sudomarc/CHAD.git
```

L'interface TUI utilise Textual. Pour installer cette dépendance dans l'environnement pipx :

```bash
pipx inject chad "textual>=8.0"
```

## Premières commandes

```bash
chad --version
chad --help
chad tui
```

Dans la TUI, utilise :

- `/provider` : ouvre la liste interactive des fournisseurs disponibles. La liste indique le fournisseur courant et si une clé est déjà enregistrée pour chacun.
- `/provider nvidia`, `/provider openai`, `/provider google` ou `/provider anthropic` : sélectionne directement un fournisseur.
- `/models` : parcourt le catalogue du fournisseur courant et affiche le prix (`FREE`, `PAID`, `UNKNOWN`) et la prise en charge des appels d'outils.
- `/model <id>` : fixe le modèle manuellement.
- `/status`, `/clear`, `/help`, `/exit` : état du runtime, effacement de la conversation, aide et quitter.

Les prix viennent de Models.dev (USD par million de tokens). Un prix nul est un tarif de référence à zéro, pas une garantie d'accès illimité ou de disponibilité sur ton compte. Les modèles sans prix publié apparaissent comme « tarif inconnu ». L'accès gratuit NVIDIA reste un accès d'essai/prototypage avec limites et conditions de production.

Le fournisseur et le modèle sélectionnés sont écrits dans `chad.toml` pour les prochains `chad run`. La TUI exécute l'agent : les tours sont envoyés au fournisseur choisi et les appels d'outils demandent une permission.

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

L'enregistrement est protégé par un fichier de verrou : deux instances qui
enregistrent une clé en même temps conservent les deux clés. Si le fichier est
abîmé, l'interface affiche le chemin du fichier et te demande de le
réparer ou de le supprimer — le message n'affiche jamais son contenu, car il
peut contenir la clé.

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

- Si l'architecture native n'est pas `amd64`, utilise le [paquet Debian direct](#paquet-debian-direct--solution-de-secours).
- Si l'architecture est `amd64` mais que `Candidate` vaut `(none)`, force le renouvellement des seuls index CHAD puis vérifie à nouveau :

```bash
sudo rm -f /var/lib/apt/lists/*sudomarc.github.io*CHAD*
sudo apt update
apt-cache policy chad
```

- Si `Candidate` reste à `(none)`, installe le fichier `.deb` depuis le [site officiel](https://sudomarc.github.io/CHAD/). Le dépôt APT doit être corrigé côté publication ; ne désactive pas `apt-secure`.

Les erreurs provenant d'un autre dépôt (par exemple un dépôt tiers inaccessible) sont distinctes du dépôt CHAD. Ne les confonds pas avec une erreur de signature ou d'index CHAD.

### Autres problèmes

- **Python trop ancien :** CHAD exige Python 3.11+. Vérifie avec `python3 --version`.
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
