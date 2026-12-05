#!/bin/sh
# The updater: a sidecar of the Compose install (the `updater` service in docker-compose.yml, profile `updater`).
# It watches a folder for a version the admin asks for, then backs up the database and moves the stack to that release.
#
# The app container never gets Docker access. All it can do is write a version string into the request folder, and
# everything below treats the string as untrusted: it must be a plain vX.Y.Z, newer than the running version, and
# published as both images. Progress goes to the status folder, which the app can only read. This container holds the
# Docker socket and the project folder (docker-compose.yml, .env, backups/), and it runs only this script.
#
#   shopnex-update.sh          watch for requests (what the container runs)
#   shopnex-update.sh --once   handle one waiting request and exit (used by deploy/test-update.sh)
set -u

DIR="${SHOPNEX_DIR:-/project}"
REPO="${SHOPNEX_REPO:-shopnex-ai/shopnex}"
REQUEST="${UPDATER_REQUEST_DIR:-/updater/request}/pending"
STATUS_DIR="${UPDATER_STATUS_DIR:-/updater/status}"
BACKUPS="$DIR/backups"
KEEP_BACKUPS=5
VERSION=""

status() { # state step message
  printf '{"state":"%s","version":"%s","step":"%s","message":"%s","at":%s}\n' "$1" "$VERSION" "$2" "$3" "$(date +%s)" \
    > "$STATUS_DIR/status.json.tmp" && mv -f "$STATUS_DIR/status.json.tmp" "$STATUS_DIR/status.json"
}
fail() { status failed "$1" "$2"; echo "shopnex-update: $2" >&2; exit 1; }

# The admin shows the one-click button only while this is fresh: without this container nothing would act on a request
heartbeat() { date +%s > "$STATUS_DIR/alive.tmp" && mv -f "$STATUS_DIR/alive.tmp" "$STATUS_DIR/alive"; }

env_get() { sed -n "s/^$1=//p" "$DIR/.env" 2>/dev/null | head -n 1; }
env_set() {
  { grep -v "^$1=" "$DIR/.env" 2>/dev/null || true; printf '%s=%s\n' "$1" "$2"; } > "$DIR/.env.tmp" && mv -f "$DIR/.env.tmp" "$DIR/.env"
  chmod 600 "$DIR/.env"
}

is_release() { printf '%s' "$1" | grep -Eq '^v?[0-9]+\.[0-9]+\.[0-9]+$'; }
newer() { # newer A B: is release A newer than release B
  awk -v a="${1#v}" -v b="${2#v}" 'BEGIN {
    split(a, x, "."); split(b, y, ".")
    for (i = 1; i <= 3; i++) if (x[i] + 0 != y[i] + 0) exit !(x[i] + 0 > y[i] + 0)
    exit 1
  }'
}

compose() { docker compose --project-directory "$DIR" "$@"; }
# Everything but this container: it is replaced last, because replacing it ends this script
stack() { compose config --services | grep -vx updater; }
up() {
  services="$(stack)"
  # No names would start every service, this one included
  [ -n "$services" ] || return 1
  # shellcheck disable=SC2086
  compose up -d --remove-orphans $services >/dev/null 2>&1
}

run_update() {
  # The app can write this folder, so the request is whatever it made: a link could point at any file this container
  # can read (the .env, with the secrets), so only a plain file is read
  VERSION=""
  if [ -L "$REQUEST" ]; then
    rm -rf "$REQUEST"
    fail checking "Refused: the request is not a plain file."
  fi
  # Read, then delete right away so a failure below can never leave the request to be handled again. Only characters a
  # release tag can contain survive, which also keeps the status JSON well-formed
  requested="$(head -c 32 "$REQUEST" 2>/dev/null | tr -cd 'v0-9.')"
  rm -rf "$REQUEST"
  cd "$DIR" || exit 1
  mkdir -p "$BACKUPS"
  chmod 700 "$BACKUPS"

  # ── check the request ──────────────────────────────────────────────────────
  status running checking "Checking the request"
  # Nothing the app wrote reaches the status (which it can read) until it is known to be a release tag
  printf '%s' "$requested" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || fail checking "Refused: the requested version is not a release tag."
  VERSION="$requested"
  CURRENT="$(env_get SHOPNEX_VERSION)"
  [ "$VERSION" != "$CURRENT" ] || fail checking "Already on $VERSION."
  # A stack pinned to latest, a commit or an edge build is not a release: any release is a way forward from it
  if is_release "$CURRENT"; then
    newer "$VERSION" "$CURRENT" || fail checking "Refused: $VERSION is older than the running $CURRENT."
  fi
  for image in "ghcr.io/$REPO:$VERSION" "ghcr.io/$REPO-stripe:$VERSION"; do
    docker manifest inspect "$image" >/dev/null 2>&1 || fail checking "Refused: $image is not published."
  done

  # ── back up the database ───────────────────────────────────────────────────
  status running backup "Backing up the database"
  BACKUP="$BACKUPS/shopnex-$(date +%Y%m%d-%H%M%S)-before-$VERSION.sql"
  # The dump holds customer data: readable by root only
  (umask 077 && compose exec -T db pg_dump -U shopnex shopnex > "$BACKUP" 2>/dev/null) && [ -s "$BACKUP" ] \
    || { rm -f "$BACKUP"; fail backup "The database backup failed, so nothing was changed."; }
  gzip -f "$BACKUP"
  ls -1t "$BACKUPS"/*.sql.gz 2>/dev/null | tail -n +"$((KEEP_BACKUPS + 1))" | xargs -r rm -f

  # ── fetch and check the new Compose file ───────────────────────────────────
  status running download "Downloading $VERSION"
  NEW="$DIR/docker-compose.yml.new"
  curl -fsSL --max-time 30 "https://raw.githubusercontent.com/$REPO/$VERSION/deploy/docker-compose.yml" -o "$NEW" \
    || { rm -f "$NEW"; fail download "Could not download the Compose file for $VERSION."; }
  # Changes of your own belong in docker-compose.override.yml: docker-compose.yml is replaced by each release's
  OVERRIDE=""
  [ ! -f "$DIR/docker-compose.override.yml" ] || OVERRIDE="-f $DIR/docker-compose.override.yml"
  # shellcheck disable=SC2086
  SHOPNEX_VERSION="$VERSION" compose -f "$NEW" $OVERRIDE config -q >/dev/null 2>&1 \
    || { rm -f "$NEW"; fail download "The Compose file for $VERSION did not validate."; }

  cp -f "$DIR/docker-compose.yml" "$DIR/docker-compose.yml.prev"
  if [ -f "$DIR/.env" ]; then cp -f "$DIR/.env" "$DIR/.env.prev"; else : > "$DIR/.env.prev"; fi
  mv -f "$NEW" "$DIR/docker-compose.yml"
  env_set SHOPNEX_VERSION "$VERSION"

  rollback() { # step
    mv -f "$DIR/docker-compose.yml.prev" "$DIR/docker-compose.yml"
    mv -f "$DIR/.env.prev" "$DIR/.env"
    up
    fail "$1" "Update to $VERSION failed and the previous files were restored. A database backup is in $BACKUPS."
  }

  status running pull "Pulling the new images"
  compose pull -q >/dev/null 2>&1 || rollback pull

  # ── switch over ────────────────────────────────────────────────────────────
  status running restart "Restarting ShopNex"
  up || rollback restart

  tries=0
  until curl -fsS -o /dev/null http://shopnex:3000/admin/login 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || rollback health
    sleep 2
  done

  rm -f "$DIR/docker-compose.yml.prev" "$DIR/.env.prev"
  status done done "Updated to $VERSION"
  # This container is not recreated: its `.` mount is the project folder as this container sees it, which is not a path
  # on the host. It keeps running until the next `docker compose up -d` on the host replaces it with the new image.
}

mkdir -p "$STATUS_DIR"
if [ "${1:-}" = "--once" ]; then
  { [ -f "$REQUEST" ] || [ -L "$REQUEST" ]; } && (run_update)
  exit 0
fi
while :; do
  heartbeat
  # A subshell, so that a failed update (`exit` in fail) ends that update and not this loop
  # A link counts too, so that it is refused and removed instead of lying there
  { [ ! -f "$REQUEST" ] && [ ! -L "$REQUEST" ]; } || (run_update)
  sleep 2
done
