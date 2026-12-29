#!/usr/bin/env bash
# Build an offline derivative of the existing OVH production image, with no
# production environment, no database connection, and no carrier activity.
set -euo pipefail
umask 077
BASE=callingagent-ovh-isolated-callbacks:20261223
PROD=callingagent-ovh-prod-candidate-20261224
NEW=callingagent-ovh-solutions-conference:ac46ff8
REF=ac46ff80c5668ee22bfdbfb23434d6e1660d3eac
REPO=Hassoun911/callingagent
expected=a31cdc67191b
baseid="$(sudo docker image inspect -f '{{.Id}}' "$BASE")"
liveid="$(sudo docker inspect -f '{{.Image}}' "$PROD")"
[[ "$baseid" == sha256:"$expected"* && "$baseid" == "$liveid" ]] || { echo "ABORT: unexpected production image"; exit 1; }
[[ "$(sudo docker inspect -f '{{.State.Running}}' "$PROD")" == true ]] || { echo 'ABORT: production not running'; exit 1; }
[[ $(df -Pk / | awk 'END{print $4}') -ge 3145728 ]] || { echo 'ABORT: less than 3GiB free'; exit 1; }
curl -fsS --max-time 15 https://callingagent.ca/api/healthz >/dev/null
work=$(mktemp -d "$HOME/.callingagent-conference-build.XXXXXX")
echo "Build workspace: $work"
cd "$work"
fetch() {
  local file=$1 hash=$2
  mkdir -p "$(dirname "$file")"
  gh api -H 'Accept: application/vnd.github.raw+json' "repos/$REPO/contents/$file?ref=$REF" >"$file"
  echo "$hash  $file" | sha256sum -c -
}
fetch artifacts/api-server/src/routes/index.ts d2c0bd93b246950ad493de76cb6e7124c1fc3f557aef2d89a20a5a4788bf9c72
fetch artifacts/call-center/src/pages/company-detail.tsx 07ca80dfddb4a2d1e27438c7a4ea445ec8c529dbba5b7f6efaecefbd2423c89b
fetch artifacts/api-server/src/lib/solutions-conference-policy.ts c5fa7f14dd4072050f1ae8e106680daec05e82238fcbe809b98314e21f0853d3
fetch artifacts/api-server/src/routes/solutions-conference.ts cd6304f3d9a99aeb35b70a5bca9eb5553976880bd415dfa58bf6cd833440950a
fetch artifacts/call-center/src/components/solutions-conference.tsx 797fa521639126b5294b68395274cbf22504a3300e526736ff3f5285dd5bbd59
fetch .github/scripts/solutions-conference-policy.test.mjs f81db30f284821831412f7db27f6946956a45c2f48be804157756cd70aad95d5
cat > Dockerfile <<'DOCKERFILE'
FROM callingagent-ovh-isolated-callbacks:20261223
USER root
WORKDIR /app
RUN echo '449bca6022b5c437211c9f1e17b7d7f51cf85581f1eb7058bdb14544cf926b1b  artifacts/api-server/src/routes/index.ts' | sha256sum -c - && echo 'f85fab7c88b87d8a803120944373ad2dc99b4aaf6fe9a6a3cd5d60a92dc801e2  artifacts/call-center/src/pages/company-detail.tsx' | sha256sum -c -
COPY --chown=node:node artifacts/ /app/artifacts/
COPY --chown=node:node .github/scripts/solutions-conference-policy.test.mjs /app/.github/scripts/solutions-conference-policy.test.mjs
RUN node --experimental-strip-types --test .github/scripts/solutions-conference-policy.test.mjs
RUN cd /app/artifacts/api-server && node ./build.mjs
RUN PORT=5000 BASE_PATH=/ pnpm --filter @workspace/call-center run build
RUN node --check artifacts/api-server/dist/index.mjs && grep -q 'ca_solutions_conference' artifacts/api-server/dist/index.mjs && grep -rl 'Three-way conference' artifacts/call-center/dist/public/assets >/dev/null
USER node
LABEL org.opencontainers.image.revision="ac46ff80c5668ee22bfdbfb23434d6e1660d3eac"
DOCKERFILE
sudo docker build --network none --pull=false -t "$NEW" .
sudo docker image inspect -f '{{.Id}}' "$NEW"
echo 'CONFERENCE_BUILD_READY: production unchanged; no provider calls made.'
