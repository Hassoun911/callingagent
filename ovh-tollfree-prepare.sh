#!/usr/bin/env bash
# Build the toll-free fix offline; never stop or modify a running container.
set -euo pipefail
umask 077
PROD=callingagent-ovh-prod-candidate-20261224
BASE=callingagent-ovh-solutions-conference:1179da1
NEW=callingagent-ovh-solutions-conference:611da1d
REF=611da1d128154cbffad715b5cb4ab6719e8507af
REPO=Hassoun911/callingagent
baseid="$(sudo docker image inspect -f '{{.Id}}' "$BASE")"
liveid="$(sudo docker inspect -f '{{.Image}}' "$PROD")"
[[ "$baseid" == "$liveid" ]] || { echo 'ABORT: production image changed'; exit 1; }
[[ "$(sudo docker inspect -f '{{.State.Running}}' "$PROD")" == true ]] || { echo 'ABORT: production not running'; exit 1; }
[[ $(df -Pk / | awk 'END{print $4}') -ge 3145728 ]] || { echo 'ABORT: less than 3GiB free'; exit 1; }
curl -fsS --max-time 15 https://callingagent.ca/api/healthz >/dev/null
work=$(mktemp -d "$HOME/.callingagent-tollfree-build.XXXXXX")
trap 'rm -rf "$work"' EXIT
cd "$work"
fetch() {
  local path=$1 hash=$2
  mkdir -p "$(dirname "$path")"
  gh api -H 'Accept: application/vnd.github.raw+json' "repos/$REPO/contents/$path?ref=$REF" >"$path"
  echo "$hash  $path" | sha256sum -c -
}
fetch artifacts/api-server/src/lib/solutions-conference-policy.ts da005d994a018f73ad71164df136e51754914f84c04dd52a35d8d5baa9bd3534
fetch artifacts/api-server/src/routes/solutions-conference.ts 89a4824799aed4bafca98b3db7fd2dd5cf38ce68c99b8a260daa158cbdfb43b5
fetch artifacts/call-center/src/components/solutions-conference.tsx 1c949ce3726a5117b25012e99029a8486a3d1ca47277645cb760b673b7dad2fc
fetch .github/scripts/solutions-conference-policy.test.mjs a552c5c759711a20bab3f3434be8f4a937b2df89a7f03589ec113e96fd82b8bc
cat > Dockerfile <<'DOCKERFILE'
FROM callingagent-ovh-solutions-conference:1179da1
USER root
WORKDIR /app
RUN printf '%s\n' 'ce48c300a67d3ed5028e4cee8add2f208e4c1b74471fdfb15b8014da2f1f7503  artifacts/api-server/src/lib/solutions-conference-policy.ts' '8793c0fcb31ef2311c73ca0dc5da8c4ed8f45e0a2467bff8b5f71b9cb357f14b  artifacts/api-server/src/routes/solutions-conference.ts' '7edf3207d707eb17c425a0e2d57937a2896aba42d0be96f0a81283ae15980e12  artifacts/call-center/src/components/solutions-conference.tsx' | sha256sum -c -
COPY --chown=node:node artifacts/ /app/artifacts/
COPY --chown=node:node .github/scripts/solutions-conference-policy.test.mjs /app/.github/scripts/solutions-conference-policy.test.mjs
RUN node --experimental-strip-types --test .github/scripts/solutions-conference-policy.test.mjs
RUN cd /app/artifacts/api-server && node ./build.mjs
RUN PORT=5000 BASE_PATH=/ pnpm --filter @workspace/call-center run build
RUN node --check artifacts/api-server/dist/index.mjs && grep -q 'Enter a valid Canadian or North American toll-free number' artifacts/api-server/dist/index.mjs && grep -rl 'Canada / toll-free' artifacts/call-center/dist/public/assets >/dev/null
USER node
LABEL org.opencontainers.image.revision="611da1d128154cbffad715b5cb4ab6719e8507af"
DOCKERFILE
sudo docker build --network none --pull=false -t "$NEW" .
[[ "$(sudo docker inspect -f '{{.Image}}' "$PROD")" == "$liveid" && "$(sudo docker image inspect -f '{{.Id}}' "$BASE")" == "$baseid" ]] || { echo 'ABORT: base or production changed during build'; exit 1; }
printf 'BASE_IMAGE %s\n' "$baseid"
printf 'NEW_IMAGE %s\n' "$(sudo docker image inspect -f '{{.Id}}' "$NEW")"
echo 'TOLLFREE_BUILD_READY: production unchanged.'
