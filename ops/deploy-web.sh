#!/usr/bin/env bash
# Activates a static web release for hanul-on.site.
# Installed as root:root 0755 at /usr/local/sbin/hanulon-web-deploy and run
# through sudo by /usr/local/bin/hanulon-web-ssh.
#
#   hanulon-web-deploy check          preflight: nginx serves the active release
#   hanulon-web-deploy <commit SHA>   release tar.gz from scripts/build-web.js on stdin
#
# A release is unpacked by the unprivileged deploy account into a staging
# directory, checked against its .sha256sums manifest, made root-owned
# (directories 755, files 644), moved to releases/<SHA> and activated by
# atomically replacing the current symlink. Running the same SHA again is a
# no-op. The newest releases are kept for rollback.
set -euo pipefail

base=/var/www/hanulon-web
releases="$base/releases"
current="$base/current"
state=/var/lib/hanulon-web
deploy_user=hanulon-web-deploy
site_host=hanul-on.site
keep_releases=5
max_upload_bytes=$((50 * 1024 * 1024))
required_files=(login.html menu.html boss_schedule.html privacy.html delete-account.html api-config.js app.js)
api_origin_line='window.ODIN_API_ORIGIN = window.location.origin;'
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 022

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

[[ $# == 1 ]] || fail "Usage: hanulon-web-deploy check | <40-hex commit SHA>"
[[ $EUID == 0 ]] || fail "Run as root."
operation=$1
[[ "$operation" == check || "$operation" =~ ^[0-9a-f]{40}$ ]] || fail "Unknown operation."

# True when nginx serves the given release for the site. Pages are often
# identical between releases, so compare the release's own .deploy-sha.
serves_release() {
  local release=$1 expected served attempt
  expected=$(cat "$release/.deploy-sha") || return 1
  for attempt in 1 2 3 4 5; do
    served=$(curl --noproxy '*' --fail --silent --show-error --max-time 10 \
      --resolve "$site_host:443:127.0.0.1" -H 'Cache-Control: no-cache' \
      "https://$site_host/.deploy-sha") || served=""
    if [[ -n "$served" && "$served" == "$expected" ]]; then
      return 0
    fi
    sleep "$attempt"
  done
  return 1
}

switch_current() {
  local link="$base/.current.$$"
  ln -sTf "$1" "$link"
  mv -Tf "$link" "$current"
}

id "$deploy_user" >/dev/null
test -d "$releases" || fail "Missing $releases."
test -L "$current" || fail "$current must be a symlink."
active=$(readlink -f "$current")
[[ "$active" == "$releases/"* && -d "$active" ]] || fail "$current must point inside $releases."
systemctl is-active --quiet nginx || fail "nginx is not running."

if [[ "$operation" == check ]]; then
  nginx -t -q
  test -s "$active/.deploy-sha" || fail "The active release has no .deploy-sha."
  serves_release "$active" || fail "https://$site_host/.deploy-sha does not match the active release."
  printf 'Active release: %s\n' "$(cat "$active/.deploy-sha")"
  printf 'Web deployment preflight passed.\n'
  exit 0
fi

install -d -m 0755 "$state"
exec 9>"$state/deploy.lock"
flock -n 9 || fail "Another web deployment is running."

target="$releases/$operation"
if [[ "$active" == "$target" ]]; then
  # Consume the upload so an idempotent retry does not break the SSH stream.
  cat >/dev/null
  printf 'Release %s is already active.\n' "$operation"
  exit 0
fi

# Leftovers of an interrupted run (the lock guarantees none is in use).
find "$releases" -mindepth 1 -maxdepth 1 -type d \( -name '.staging.*' -o -name '.replaced.*' \) -exec rm -rf {} +

staging=$(mktemp -d "$releases/.staging.$operation.XXXXXXXX")
replaced=""
cleanup() {
  rm -rf "$staging"
  if [[ -n "$replaced" ]]; then rm -rf "$replaced"; fi
  rm -f "$base/.current.$$"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

chown "$deploy_user:" "$staging"
chmod 0700 "$staging"
head -c "$max_upload_bytes" |
  runuser -u "$deploy_user" -- tar --no-same-owner --no-same-permissions -xzf - -C "$staging"

chown -hR root:root "$staging"
if [[ -n $(find "$staging" -mindepth 1 ! -type f ! -type d -print -quit) ]]; then
  fail "The release may contain only regular files and directories."
fi
find "$staging" -type d -exec chmod 0755 {} +
find "$staging" -type f -exec chmod 0644 {} +

manifest="$staging/.sha256sums"
test -f "$manifest" || fail "The release has no .sha256sums manifest."
(cd "$staging" && sha256sum --check --strict --quiet .sha256sums) || fail "Release files do not match the manifest."
if ! diff <(cd "$staging" && find . -type f ! -path ./.sha256sums -printf '%P\n' | LC_ALL=C sort) \
  <(cut -c67- "$manifest" | LC_ALL=C sort) >/dev/null; then
  fail "The release contains files that are not in its manifest."
fi
rm -f "$manifest"

for file in "${required_files[@]}"; do
  test -s "$staging/$file" || fail "Required file missing: $file"
done
IFS= read -r first_line < "$staging/api-config.js" || true
[[ "$first_line" == "$api_origin_line" ]] || fail "api-config.js must start with the same-origin API line."

printf '%s\n' "$operation" > "$staging/.deploy-sha"
chmod 0644 "$staging/.deploy-sha"

if [[ -e "$target" ]]; then
  # The same SHA was deployed before but is not active: replace it.
  replaced=$(mktemp -d "$releases/.replaced.$operation.XXXXXXXX")
  mv -T "$target" "$replaced/release"
fi
mv -T "$staging" "$target"

switch_current "$target"
if ! serves_release "$target"; then
  switch_current "$active"
  fail "nginx did not serve the new release. Rolled back to $(basename "$active")."
fi

printf '%s\n' "$active" > "$state/previous-release"
printf '%s %s previous=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$operation" "$(basename "$active")" >> "$state/deploy.log"

# Keep the newest releases, always including the active and the previous one.
kept=0
while IFS= read -r release; do
  if [[ "$release" == "$target" || "$release" == "$active" ]]; then
    continue
  fi
  kept=$((kept + 1))
  if ((kept > keep_releases - 2)); then
    rm -rf -- "$release"
  fi
done < <(find "$releases" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9a-f]{40}' \
  -printf '%T@ %p\n' | sort -rn | cut -d' ' -f2-)

printf 'Active release: %s (previous: %s)\n' "$operation" "$(basename "$active")"
