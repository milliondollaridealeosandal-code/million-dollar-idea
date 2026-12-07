#!/bin/bash
set -euo pipefail
set +x
cd "$(dirname "$0")/../cloudflare/mdi-backend"
export PATH="/Users/leosandal/.local/node/bin:$PATH"
trap 'unset razorpay_id razorpay_secret' EXIT
printf '\nConnect Razorpay to MDI\nUse Test mode first to check checkout. Live keys accept real payments.\nGet both values from Razorpay Dashboard → Account & Settings → API Keys.\nYour input is hidden and is not saved to a local file.\n\n'
read -r -s -p 'Razorpay Key ID: ' razorpay_id
printf '\n'
case "$razorpay_id" in rzp_test_*|rzp_live_*) ;; *) printf 'Invalid Key ID. Expected rzp_test_ or rzp_live_.\n'; exit 1;; esac
read -r -s -p 'Razorpay Key Secret: ' razorpay_secret
printf '\n'
if [ -z "$razorpay_secret" ]; then printf 'Key Secret cannot be empty.\n'; exit 1; fi
printf '%s' "$razorpay_secret" | ./node_modules/.bin/wrangler secret put RAZORPAY_KEY_SECRET
printf '%s' "$razorpay_id" | ./node_modules/.bin/wrangler secret put RAZORPAY_KEY_ID
unset razorpay_id razorpay_secret
printf '\nRazorpay keys saved. Return to Codex and say done.\n'
read -r -p 'Press Enter to close.'
