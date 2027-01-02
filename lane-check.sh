set -euo pipefail
pnpm exec playwright install --with-deps chromium webkit
f=0
E2E_BROWSER=chromium CI=1 pnpm e2e control-evidence-files --retries=0 --repeat-each=100 -g "a truncated file|gives the whole file" || f=1
E2E_BROWSER=webkit CI=1 pnpm e2e control-evidence-files --retries=0 --repeat-each=3 || f=1
exit $f
