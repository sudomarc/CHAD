# Installation de CHAD

## Compatibilité

La version de production de CHAD est une application TypeScript compilée en exécutable autonome par Bun. Le paquet Debian installe le binaire dans `/usr/bin/chad` : **Python et Bun ne sont pas nécessaires sur la machine cible**.

Architectures Linux officiellement publiées :

| Architecture Debian | Plateforme | Support |
| --- | --- | --- |
| `amd64` | Linux x86-64 | Oui |
| `arm64` | Linux ARM 64 bits | Oui |
| `i386` | Linux 32 bits x86 | Non |

Le paquet dépend de `libc6` (glibc 2.17 ou plus récent) et de `libstdc++6`. Vérifie l'architecture avant l'installation :

```bash
dpkg --print-architecture
```

N'essaie pas d'installer un paquet `amd64` sur `arm64`, ni l'inverse.

## Debian / Ubuntu — dépôt APT signé

Le dépôt APT CHAD publie des paquets natifs `amd64` et `arm64`. Cette méthode permet de recevoir les mises à jour par le gestionnaire de paquets.

### 1. Vérifier l'architecture

```bash
ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64|arm64) echo "Architecture prise en charge : $ARCH" ;;
  *) echo "Architecture non prise en charge : $ARCH" >&2; exit 1 ;;
esac
```

### 2. Importer la clé et ajouter le dépôt

```bash
sudo install -d -m 0755 /usr/share/keyrings
curl -fsSL https://sudomarc.github.io/CHAD/apt/KEY.asc \
  | sudo gpg --dearmor --yes -o /usr/share/keyrings/chad-archive-keyring.gpg

echo "deb [arch=$ARCH signed-by=/usr/share/keyrings/chad-archive-keyring.gpg] https://sudomarc.github.io/CHAD/apt stable main" \
  | sudo tee /etc/apt/sources.list.d/chad.list
```

### 3. Actualiser et vérifier la version candidate

```bash
sudo apt update
apt-cache policy chad
```

**Avant d'installer, vérifie que `apt-cache policy chad` affiche une version dans `Candidate`.** Le message `Hit: ... CHAD ... InRelease` confirme seulement que les métadonnées signées du dépôt ont été récupérées ; il ne prouve pas que l'index des paquets a été chargé.

### 4. Installer et vérifier

```bash
sudo apt install chad
chad --version
chad --help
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

## Paquet Debian direct

Utilise cette méthode si le dépôt APT n'est pas activé ou si APT ne présente aucune version candidate.

La version source est définie dans `package.json`. Pour un pré-release, le séparateur est converti au format Debian : `0.2.0-dev` devient `0.2.0~dev`.

```bash
VERSION="0.2.0-dev"
DEB_VERSION="${VERSION%%-*}"
if [[ "$VERSION" == *-* ]]; then
  DEB_VERSION="${VERSION%%-*}~${VERSION#*-}"
fi
ARCH="$(dpkg --print-architecture)"

case "$ARCH" in
  amd64|arm64) ;;
  *) echo "Architecture non prise en charge : $ARCH" >&2; exit 1 ;;
esac

PACKAGE="chad_${DEB_VERSION}_${ARCH}.deb"
curl -fLO "https://sudomarc.github.io/CHAD/downloads/$PACKAGE"
sudo apt install "./$PACKAGE"
chad --version
```

Cette méthode n'ajoute pas le dépôt APT CHAD. Pour mettre à jour CHAD, télécharge et installe le nouveau fichier `.deb` de ton architecture.

## Développement depuis les sources

Cette section concerne les contributeurs, pas l'installation sur une machine cible.

Prérequis : Node.js 22+ et Bun. À la racine du dépôt :

```bash
bun install
bun run typecheck
bun run lint
bun run test
bun build --compile --outfile chad src/cli/index.ts
./chad --version
```

Les sources Python historiques de `src/chad/` et leur suite de tests sont conservées temporairement pendant la vérification de parité issue d'ADR-0004. Elles ne sont pas utilisées par les paquets Debian ni par les instructions d'installation de CHAD. Les scripts Python restants servent uniquement à la maintenance du dépôt APT et du site d'installation.

## Premières commandes

Après installation :

```bash
chad --version
chad --help
chad run "Inspecte ce dépôt et résume son architecture"
```

Sans fournisseur explicitement configuré, CHAD utilise son fournisseur fictif déterministe de test. Configure un fournisseur et sa clé API avant d'attendre des réponses d'un vrai modèle.

## Configuration d'un fournisseur

Exemple de fichier `chad.toml` placé à la racine du workspace :

```toml
[chad]
provider = "openai"
model = "MODEL_ID"
```

Pour NVIDIA NIM (API Catalog), par exemple :

```toml
[chad]
provider = "nvidia"
model = "nvidia/nemotron-3.5-lightning-30b-a3b"
```

Définis la clé API dans l'environnement du terminal, sans l'inscrire dans `chad.toml` :

```bash
read -rsp "NVIDIA API key: " NVIDIA_API_KEY
echo
export NVIDIA_API_KEY
chad run "Inspecte ce dépôt et résume son architecture"
```

Pour OpenAI, Anthropic, Google Gemini ou LapisLLM, utilise respectivement `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY` ou `LAPISLLM_API_KEY`. Le nom du modèle dépend du fournisseur et de ton compte.

Ne committe jamais une clé API et ne la partage pas dans un dépôt ou un journal.

## Dépannage

### `Unable to locate package chad`

Un dépôt peut répondre avec `InRelease` sans que le paquet soit présent dans l'index APT utilisable par ta machine.

Vérifie :

```bash
dpkg --print-architecture
apt-cache policy chad
grep -Rns 'sudomarc.github.io/CHAD' \
  /etc/apt/sources.list /etc/apt/sources.list.d/ 2>/dev/null
```

- Si l'architecture native n'est ni `amd64` ni `arm64`, les paquets Linux CHAD ne sont pas compatibles avec cette machine.
- Si l'architecture est prise en charge mais que `Candidate` vaut `(none)`, renouvelle les seuls index CHAD :

```bash
sudo rm -f /var/lib/apt/lists/*sudomarc.github.io*CHAD*
sudo apt update
apt-cache policy chad
```

- Si aucune version candidate n'apparaît, utilise le [paquet Debian direct](#paquet-debian-direct).

Ne désactive jamais `apt-secure`, n'utilise pas `trusted=yes` et n'ajoute pas de dépôt non signé.

### Autres problèmes

- **Bibliothèque manquante :** vérifie que `libc6` et `libstdc++6` sont installés depuis les dépôts Debian/Ubuntu.
- **Signature APT invalide :** vérifie que la clé `KEY.asc` provient du site officiel et que l'horloge système est correcte.
- **Le modèle ne répond pas :** vérifie le fournisseur, l'identifiant du modèle et la variable d'environnement de la clé API.

## Publication du dépôt APT (mainteneurs)

Le workflow GitHub Actions construit les exécutables sur des runners Linux natifs x86-64 et ARM64, vérifie la version, le binaire et l'architecture ELF, puis crée un paquet Debian par architecture. Le workflow refuse de publier un index APT si l'un des deux paquets est manquant ou si leurs métadonnées ne correspondent pas.

Le dépôt APT signé est publié uniquement si les secrets suivants sont disponibles :

- `CHAD_APT_GPG_PRIVATE_KEY` : clé privée ASCII-armored dédiée à la signature de l'archive.
- `CHAD_APT_GPG_PASSPHRASE` : facultatif, si la clé privée est protégée par une phrase secrète.

La clé privée ne doit jamais être committée ni affichée dans les logs. La clé publique exportée devient `apt/KEY.asc` sur GitHub Pages.

Dans les paramètres du dépôt, configure GitHub Pages avec **Source: GitHub Actions**.
