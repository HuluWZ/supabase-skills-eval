#!/usr/bin/env bash
# Fetch the skill under test at a pinned commit so every run uses the same text.
set -euo pipefail
SHA="c9be0e931b7930f7d02126d04774d904c381e7d7"
DEST=".cache/agent-skills"
if [ -d "$DEST/.git" ] && [ "$(git -C "$DEST" rev-parse HEAD)" = "$SHA" ]; then
  echo "skill already at $SHA"; exit 0
fi
mkdir -p .cache
git clone --quiet https://github.com/supabase/agent-skills "$DEST"
git -C "$DEST" checkout --quiet "$SHA"
echo "skill fetched at $SHA"
