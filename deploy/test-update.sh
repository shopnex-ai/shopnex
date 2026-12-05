#!/bin/sh
# Tests of shopnex-update.sh against a fake docker and curl: what it refuses, what a good update leaves behind, and
# that a failed one puts the previous files back. Nothing here needs Docker.
#
#   sh deploy/test-update.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'kill $loop_pid 2>/dev/null; rm -rf "$work"' EXIT
loop_pid=""
fails=0

expect() { # description command...
  desc="$1"; shift
  if "$@"; then printf '  ok    %s\n' "$desc"; else printf '  FAIL  %s\n' "$desc"; fails=$((fails + 1)); fi
}

# A project folder with an old release installed, and fakes for the two commands that touch the outside world
setup() { # name current-version
  root="$work/$1"
  export SHOPNEX_DIR="$root/project" UPDATER_REQUEST_DIR="$root/request" UPDATER_STATUS_DIR="$root/status"
  export CALLS="$root/calls" FAKE_UP_COUNT="$root/up-count"
  mkdir -p "$SHOPNEX_DIR" "$UPDATER_REQUEST_DIR" "$UPDATER_STATUS_DIR" "$root/bin"
  printf 'services: { shopnex: { image: old } }\n' > "$SHOPNEX_DIR/docker-compose.yml"
  printf 'SHOPNEX_VERSION=%s\nSHOPNEX_SECRET=keep-me\n' "$2" > "$SHOPNEX_DIR/.env"
  : > "$CALLS"
  unset FAKE_MISSING_IMAGE FAKE_FIRST_UP_FAILS FAKE_DOWNLOAD_FAILS

  cat > "$root/bin/docker" <<'FAKE'
#!/bin/sh
echo "docker $*" >> "$CALLS"
case "$*" in
  "manifest inspect"*) [ -z "${FAKE_MISSING_IMAGE:-}" ] ;;
  *"config --services"*) printf 'db\nshopnex\nstripe\nupdater\n' ;;
  *"config -q"*) exit 0 ;;
  *" exec "*) echo 'CREATE TABLE orders ();' ;;
  *" pull "*) exit 0 ;;
  *" up -d --remove-orphans"*)
    # The first start of the new version fails; starting the old one again works
    if [ -n "${FAKE_FIRST_UP_FAILS:-}" ] && [ ! -f "$FAKE_UP_COUNT" ]; then : > "$FAKE_UP_COUNT"; exit 1; fi ;;
esac
FAKE
  cat > "$root/bin/curl" <<'FAKE'
#!/bin/sh
echo "curl $*" >> "$CALLS"
out=""
while [ $# -gt 0 ]; do
  [ "$1" = -o ] && out="$2"
  shift
done
[ "$out" = /dev/null ] && exit 0
[ -z "${FAKE_DOWNLOAD_FAILS:-}" ] || exit 22
printf 'services: { shopnex: { image: new } }\n' > "$out"
FAKE
  # The health check and the watch loop wait between tries; here they barely do
  printf '#!/bin/sh\nexec /bin/sleep 0.05\n' > "$root/bin/sleep"
  chmod +x "$root/bin/"*
  export PATH="$root/bin:$ORIG_PATH"
}
ORIG_PATH="$PATH"

request() { printf '%s' "$1" > "$UPDATER_REQUEST_DIR/pending"; sh "$here/shopnex-update.sh" --once 2>/dev/null; }
status_has() { grep -q "$1" "$UPDATER_STATUS_DIR/status.json"; }
env_has() { grep -qx "$1" "$SHOPNEX_DIR/.env"; }
called() { grep -q "$1" "$CALLS"; }
not() { ! "$@"; }
compose_is() { grep -q "image: $1" "$SHOPNEX_DIR/docker-compose.yml"; }
no_request() { [ ! -f "$UPDATER_REQUEST_DIR/pending" ]; }
untouched() { env_has 'SHOPNEX_VERSION=v1.0.0' && compose_is old && not called ' pull ' && not called ' up '; }

echo "refuses what is not a newer, published release"
setup bad-version v1.0.0; request 'v1.2'
expect "a version that is not a release tag" status_has '"state":"failed","version":"","step":"checking"'
expect "and changes nothing" untouched
expect "and the request is gone" no_request
setup link v1.0.0; printf 'SHOPNEX_VERSION=v1.0.0\nSHOPNEX_SECRET=keep-me\n' > "$root/secret"
ln -s "$root/secret" "$UPDATER_REQUEST_DIR/pending"; sh "$here/shopnex-update.sh" --once 2>/dev/null
expect "a link to a file of the updater" status_has 'not a plain file'
expect "and leaks nothing of that file into the status" not status_has '1.0.0'
link_gone_file_kept() { [ ! -L "$UPDATER_REQUEST_DIR/pending" ] && [ -s "$root/secret" ]; }
expect "and removes the link, not the file" link_gone_file_kept
setup dir v1.0.0; mkdir "$UPDATER_REQUEST_DIR/pending"; sh "$here/shopnex-update.sh" --once 2>/dev/null
expect "a request that is a folder is cleared instead of tried again" no_request
setup older v1.0.0; request v0.9.0
expect "an older release" status_has 'older than the running v1.0.0'
expect "and changes nothing" untouched
setup same v1.0.0; request v1.0.0
expect "the release it already runs" status_has 'Already on v1.0.0'
setup missing v1.0.0; export FAKE_MISSING_IMAGE=1; request v1.1.0
expect "a release whose images are not published" status_has 'is not published'
expect "and takes no backup" not called ' exec '
setup bad-download v1.0.0; export FAKE_DOWNLOAD_FAILS=1; request v1.1.0
expect "a release whose Compose file cannot be fetched" status_has '"step":"download"'
expect "and changes nothing" untouched

echo "a good update"
setup good v1.0.0; request v1.1.0
expect "finishes" status_has '"state":"done"'
expect "pins the new version and keeps the rest of .env" env_has 'SHOPNEX_VERSION=v1.1.0'
expect "keeps the secret" env_has 'SHOPNEX_SECRET=keep-me'
expect "uses the new Compose file" compose_is new
expect "backs up the database first" sh -c 'ls "$SHOPNEX_DIR"/backups/shopnex-*-before-v1.1.0.sql.gz >/dev/null 2>&1'
expect "restarts everything but the updater" called 'up -d --remove-orphans db shopnex stripe$'
expect "then replaces the updater" called 'up -d --no-deps updater'
expect "leaves no leftovers" sh -c '[ ! -f "$SHOPNEX_DIR/.env.prev" ] && [ ! -f "$SHOPNEX_DIR/docker-compose.yml.prev" ]'
setup from-commit abc1234; request v1.1.0
expect "moves from a commit or edge build to a release" status_has '"state":"done"'

echo "a failed update"
setup rollback v1.0.0; export FAKE_FIRST_UP_FAILS=1; request v1.1.0
expect "reports where it failed" status_has '"state":"failed","version":"v1.1.0","step":"restart"'
restored() { env_has "SHOPNEX_VERSION=v1.0.0" && compose_is old; }
expect "restores .env and the Compose file" restored
expect "starts the old version again" sh -c 'test "$(grep -c "up -d --remove-orphans" "$CALLS")" = 2'
expect "keeps the backup" sh -c 'ls "$SHOPNEX_DIR"/backups/*.sql.gz >/dev/null 2>&1'

echo "watching"
setup watch v1.0.0
UPDATER_REQUEST_DIR="$UPDATER_REQUEST_DIR" sh "$here/shopnex-update.sh" >/dev/null 2>&1 &
loop_pid=$!
printf 'v1.2' > "$UPDATER_REQUEST_DIR/pending"
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -f "$UPDATER_STATUS_DIR/status.json" ] && break; /bin/sleep 0.3; done
expect "writes a heartbeat the admin can see" test -s "$UPDATER_STATUS_DIR/alive"
expect "handles a request" status_has '"state":"failed"'
expect "and keeps watching after a failed one" kill -0 $loop_pid
kill $loop_pid 2>/dev/null; wait $loop_pid 2>/dev/null; loop_pid=""

[ "$fails" -eq 0 ] && echo "All passed" || { echo "$fails failed"; exit 1; }
