#!/usr/bin/env bash
# End-to-end test of the event pipeline in Docker Compose, once per transport:
#   sign up → add a site that can't resolve → "Check now" → API publishes site.down
#   → (webhook | SQS on LocalStack | Azure Queue on Azurite) → notifier logs the alert.
set -euo pipefail
API=http://localhost:5080/api
trap 'code=$?; if [ $code -ne 0 ]; then echo "--- failed; recent logs ---"; docker compose logs --tail 80 api notifier localstack azurite; fi' EXIT

wait_for() { for _ in $(seq 1 90); do curl -fsS "$1" >/dev/null 2>&1 && return 0; sleep 2; done; echo "timed out waiting for $1"; return 1; }

for provider in webhook sqs azurequeue; do
  echo "::group::transport: $provider"
  EVENTS_PROVIDER=$provider docker compose up -d --build --wait postgres localstack azurite api notifier
  wait_for http://localhost:5080/health
  wait_for http://localhost:8090/health

  email="e2e-$provider-$RANDOM@example.com"
  token=$(curl -fsS -X POST $API/auth/register -H 'Content-Type: application/json' \
    -d "{\"email\":\"$email\",\"password\":\"long-enough-password\",\"name\":\"E2E\"}" | jq -r .token)
  site=$(curl -fsS -X POST $API/sites -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    -d "{\"name\":\"Broken $provider\",\"url\":\"https://sitewatch-e2e-$provider.invalid\"}" | jq -r .id)
  status=$(curl -fsS -X POST "$API/sites/$site/check" -H "Authorization: Bearer $token" | jq -r .isUp)
  [ "$status" = "false" ] || { echo "expected the site to be down"; exit 1; }

  for _ in $(seq 1 30); do
    if docker compose logs notifier | grep -q "Broken $provider is down"; then echo "alert delivered via $provider"; break; fi
    sleep 2
  done
  docker compose logs notifier | grep -q "Broken $provider is down" || { docker compose logs api notifier | tail -60; exit 1; }
  echo "::endgroup::"
done
echo "All three transports delivered the alert."
