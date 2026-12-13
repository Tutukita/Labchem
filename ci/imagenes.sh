#!/usr/bin/env bash
# Build y publicación de la imagen de labchem, independiente del CI: el CI solo hace el login a ghcr y llama a este
# script.
#
#   ci/imagenes.sh version                 imprime VERSION validada (X.Y.Z)
#   ci/imagenes.sh chequear-version BASE   para PRs: si cambió código de la app respecto de BASE (sha o rama), VERSION
#                                          tiene que ser mayor que la de BASE. Sin registry ni credenciales.
#   ci/imagenes.sh build                   construye la imagen labchem con tag VERSION
#   ci/imagenes.sh estado                  imprime "nueva" o "publicada" (requiere login). Falla si el registry da otro
#                                          error: nunca asume que el tag está libre.
#   ci/imagenes.sh publicar                docker push (requiere login; llamar solo si estado = nueva)
#
# Variables: REGISTRY (default: ghcr.io/<cuenta del repo>), REVISION (default: git rev-parse HEAD).
set -euo pipefail

cd "$(dirname "$0")/.."

# En GitHub Actions, la cuenta del repo donde corre: un fork publica en su propia cuenta.
REPO="${GITHUB_REPOSITORY:-Tutukita/Labchem}"
OWNER="${REPO%%/*}"
REGISTRY="${REGISTRY:-ghcr.io/${OWNER,,}}"
IMAGEN=labchem
# Lo que entra en la imagen: un cambio acá sin subir VERSION no se despliega nunca.
CODIGO=(Dockerfile .dockerignore package.json package-lock.json server dist)

version() {
  local v
  v="$(tr -d '[:space:]' < VERSION)"
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "VERSION inválida: '$v' (se espera X.Y.Z)" >&2; return 1; }
  printf '%s\n' "$v"
}

chequear_version() {
  local base="${1:?falta BASE (sha o rama contra la que se compara)}" v vbase cambios
  v="$(version)"
  cambios="$(git diff --name-only "$base" HEAD -- "${CODIGO[@]}")"
  vbase="$(git show "$base:VERSION" 2>/dev/null | tr -d '[:space:]' || true)"
  if [ -z "$cambios" ]; then
    echo "OK: no cambia código de la app (${CODIGO[*]}); VERSION no hace falta subirla"
    return 0
  fi
  echo "Cambia código de la app:"; sed 's/^/  /' <<<"$cambios"
  if [ -z "$vbase" ]; then
    echo "OK: VERSION $v (no había VERSION en la base)"
    return 0
  fi
  if [ "$v" = "$vbase" ]; then
    echo "ERROR: VERSION sigue en $v. Subí VERSION para que este cambio se despliegue." >&2
    return 1
  fi
  if [ "$(printf '%s\n%s\n' "$vbase" "$v" | sort -V | tail -n1)" != "$v" ]; then
    echo "ERROR: VERSION $v es menor que la de la base ($vbase)." >&2
    return 1
  fi
  echo "OK: VERSION $vbase -> $v"
}

build() {
  local v
  v="$(version)"
  docker build -t "$REGISTRY/$IMAGEN:$v" \
    --label "org.opencontainers.image.source=https://github.com/$REPO" \
    --label "org.opencontainers.image.revision=${REVISION:-$(git rev-parse HEAD)}" \
    --label "org.opencontainers.image.version=$v" .
}

estado() {
  local v out
  v="$(version)"
  if out="$(docker manifest inspect "$REGISTRY/$IMAGEN:$v" 2>&1)"; then echo publicada; return 0; fi
  case "$out" in
    *"no such manifest"*|*"manifest unknown"*|*"not found"*) echo nueva ;;
    *) echo "ERROR consultando $REGISTRY por $IMAGEN:$v:" >&2; echo "$out" >&2; return 1 ;;
  esac
}

publicar() { docker push "$REGISTRY/$IMAGEN:$(version)"; }

case "${1:-}" in
  version) version ;;
  chequear-version) chequear_version "${2:-}" ;;
  build) build ;;
  estado) estado ;;
  publicar) publicar ;;
  *) echo "uso: $0 version|chequear-version BASE|build|estado|publicar" >&2; exit 2 ;;
esac
