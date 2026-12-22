#!/usr/bin/env bash
set -euo pipefail

releases=$1
repo=$2
mode=$3
current=${4:-}

tags=$(jq -r 'if type != "array" or (all(.[]; type == "array" and all(.[]; (.draft | type) == "boolean" and (.prerelease | type) == "boolean" and (.tag_name | type) == "string" and (.published_at == null or (.published_at | type) == "string"))) | not) then error("Invalid releases response") else [.[][] | select(.draft == false and .published_at != null and (.tag_name | test("^v[0-9]+\\.[0-9]+\\.[0-9]+$")))] | sort_by(.published_at) | reverse | .[].tag_name end' "$releases")
while IFS= read -r tag; do
    [ -n "$tag" ] || continue
    [ "$tag" != "$current" ] || continue
    git -C "$repo" rev-parse -q --verify "refs/tags/$tag^{commit}" > /dev/null || continue
    git -C "$repo" rev-list --first-parent HEAD | grep -Fx "$(git -C "$repo" rev-parse "refs/tags/$tag^{commit}")" > /dev/null || continue
    if [ "$mode" = previous ]; then
        git -C "$repo" cat-file -e "refs/tags/$tag:scripts/build-site/bookmarklet.ts" 2>/dev/null || continue
    fi
    printf '%s\t%s\n' "$tag" "$(git -C "$repo" rev-parse "refs/tags/$tag^{commit}")"
    exit 0
done <<< "$tags"

if [ "$mode" = master ]; then
    echo 'No published master release found.' >&2
    exit 1
fi
