#! /bin/sh
set -e
STRIPE_API_KEY="$(cat /run/secret/stripe_api_key)"
export STRIPE_API_KEY
exec stripe "$@"
