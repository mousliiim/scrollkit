#!/bin/sh
# Starts the ScrollKit relay (phone remote and external screens) on macOS and Linux, for people who never used a
# terminal. Uses Node.js 22+ when it is installed (or the copy this script installed before); otherwise downloads
# the current Node.js LTS from nodejs.org into your user folder (no administrator rights), after checking its
# SHA-256 against the official SHASUMS256.txt. Then starts `server.mjs --lan`. Keep the window open.
#
# Options: --yes (download without asking), --no-start (prepare Node.js and exit).
set -eu

DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
MINIMUM=22
YES=0
START=1
for argument in "$@"; do
  case "$argument" in
    --yes) YES=1 ;;
    --no-start) START=0 ;;
  esac
done

case "${LANG:-}${LC_ALL:-}" in fr*|*:fr*) FR=1 ;; *) FR=0 ;; esac
say() { if [ "$FR" = 1 ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi; }

case "$(uname -s)" in
  Darwin) OS=darwin; DEFAULT_ROOT="$HOME/Library/Application Support/ScrollKit/node" ;;
  Linux) OS=linux; DEFAULT_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}/scrollkit/node" ;;
  *) say 'This system is not supported by this script. Install Node.js from https://nodejs.org.' \
         'Ce système n’est pas pris en charge. Installe Node.js depuis https://nodejs.org.'; exit 1 ;;
esac
NODE_ROOT="${SCROLLKIT_NODE_ROOT:-$DEFAULT_ROOT}"

major() {
  [ -x "$1" ] || { echo 0; return; }
  "$1" --version 2>/dev/null | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p' | head -n 1 | grep . || echo 0
}

# Node.js already on this computer first: a double-clicked .command does not get the terminal's PATH, so the
# usual install locations are checked too (Homebrew, nvm, Volta, fnm, asdf, system). Our own copy comes last.
candidates() {
  command -v node 2>/dev/null || true
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.volta/bin/node" \
    "$HOME/.asdf/shims/node" "$HOME/.local/share/fnm/aliases/default/bin/node" \
    "$HOME/Library/Application Support/fnm/aliases/default/bin/node"; do
    echo "$candidate"
  done
  # nvm: newest installed version first.
  ls -1d "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin/node 2>/dev/null | sort -t v -k 2 -V -r 2>/dev/null || true
  echo "$NODE_ROOT/bin/node"
}

find_node() {
  candidates | while IFS= read -r candidate; do
    [ -n "$candidate" ] || continue
    if [ "$(major "$candidate")" -ge "$MINIMUM" ]; then echo "$candidate"; return 0; fi
  done
}

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then wget -q "$1" -O "$2"
  else say 'curl or wget is required to download Node.js.' 'curl ou wget est nécessaire pour télécharger Node.js.'; exit 1
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1
  fi
}

install_node() {
  case "$(uname -m)" in
    x86_64|amd64) ARCH=x64 ;;
    arm64|aarch64) ARCH=arm64 ;;
    *) say 'This processor is not supported by current Node.js releases.' 'Ce processeur n’est pas pris en charge par Node.js.'; exit 1 ;;
  esac
  TEMPORARY=$(mktemp -d "${TMPDIR:-/tmp}/scrollkit-node.XXXXXX")
  trap 'rm -rf "$TEMPORARY"' EXIT
  fetch https://nodejs.org/dist/index.json "$TEMPORARY/index.json"
  # index.json lists releases newest first; the first one with an LTS name is the current LTS.
  VERSION=$(tr '{' '\n' < "$TEMPORARY/index.json" | grep '"lts":"' | head -n 1 | sed -n 's/.*"version":"\(v[0-9.]*\)".*/\1/p')
  [ -n "$VERSION" ] || { say 'No Node.js release found.' 'Aucune version de Node.js trouvée.'; exit 1; }
  NAME="node-$VERSION-$OS-$ARCH"
  say "Downloading Node.js $VERSION (about 30 MB)..." "Téléchargement de Node.js $VERSION (environ 30 Mo)..."
  fetch "https://nodejs.org/dist/$VERSION/$NAME.tar.gz" "$TEMPORARY/$NAME.tar.gz"
  fetch "https://nodejs.org/dist/$VERSION/SHASUMS256.txt" "$TEMPORARY/SHASUMS256.txt"
  EXPECTED=$(grep "  $NAME.tar.gz\$" "$TEMPORARY/SHASUMS256.txt" | cut -d ' ' -f 1)
  if [ -z "$EXPECTED" ] || [ "$(sha256 "$TEMPORARY/$NAME.tar.gz")" != "$EXPECTED" ]; then
    say 'The download is damaged (checksum mismatch). Try again.' 'Le téléchargement est endommagé (empreinte différente). Réessaie.'
    exit 1
  fi
  tar -xzf "$TEMPORARY/$NAME.tar.gz" -C "$TEMPORARY"
  mkdir -p "$(dirname "$NODE_ROOT")"
  rm -rf "$NODE_ROOT"
  mv "$TEMPORARY/$NAME" "$NODE_ROOT"
  rm -rf "$TEMPORARY"
  trap - EXIT
}

echo 'ScrollKit'
NODE=$(find_node || true)
if [ -z "$NODE" ]; then
  echo
  say 'The phone remote needs Node.js, a free program from nodejs.org (about 30 MB).' \
      'La télécommande a besoin de Node.js, un programme gratuit de nodejs.org (environ 30 Mo).'
  say "ScrollKit can download it for you into $NODE_ROOT (no administrator rights needed)." \
      "ScrollKit peut le télécharger pour toi dans $NODE_ROOT (sans droits administrateur)."
  if [ "$YES" = 0 ]; then
    if [ "$FR" = 1 ]; then printf 'Le télécharger maintenant ? [O/n] '; else printf 'Download it now? [Y/n] '; fi
    read -r ANSWER || ANSWER=n
    case "$ANSWER" in ''|y|Y|yes|o|O|oui) ;; *)
      say 'Nothing was downloaded. You can also install Node.js yourself from https://nodejs.org.' \
          'Rien n’a été téléchargé. Tu peux aussi installer Node.js toi-même depuis https://nodejs.org.'
      exit 1 ;;
    esac
  fi
  install_node
  NODE="$NODE_ROOT/bin/node"
  [ "$(major "$NODE")" -ge "$MINIMUM" ] || { say 'Node.js could not be prepared.' 'Node.js n’a pas pu être préparé.'; exit 1; }
fi
say "Node.js: $NODE" "Node.js : $NODE"
[ "$START" = 1 ] || exit 0

echo
say 'Starting the ScrollKit relay. Keep this window open while you use the remote.' \
    'Démarrage du relais ScrollKit. Garde cette fenêtre ouverte pendant que tu utilises la télécommande.'
echo
SCROLLKIT_LAUNCHER=1
SCROLLKIT_FOLDER=$(CDPATH= cd -- "$DIR/.." && pwd)
export SCROLLKIT_LAUNCHER SCROLLKIT_FOLDER
if [ "$FR" = 1 ]; then exec "$NODE" "$DIR/server.mjs" --lan --lang fr; else exec "$NODE" "$DIR/server.mjs" --lan --lang en; fi
