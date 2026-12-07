#!/usr/bin/env bash
set -euo pipefail

REPO="${1:-elayneh/sandprint}"
ADMIN='[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}]'

echo "Merge settings: squash only, delete branches after merge"
gh api -X PATCH "repos/$REPO" --silent \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true -F allow_update_branch=true

echo "Secret scanning and push protection"
gh api -X PATCH "repos/$REPO" --silent --input - <<JSON
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON

echo "Dependabot alerts and security updates"
gh api -X PUT "repos/$REPO/vulnerability-alerts" --silent
gh api -X PUT "repos/$REPO/automated-security-fixes" --silent

echo "Private vulnerability reporting"
gh api -X PUT "repos/$REPO/private-vulnerability-reporting" --silent

echo "CodeQL code scanning"
gh api -X PATCH "repos/$REPO/code-scanning/default-setup" --silent -f state=configured || echo "  skipped, enable in Settings > Code security"

echo "Actions: read-only token, cannot approve pull requests"
gh api -X PUT "repos/$REPO/actions/permissions/workflow" --silent \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false

echo "Actions: approval required before running workflows from outside contributors"
gh api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" --silent \
  -f approval_policy=all_external_contributors || echo "  skipped, set in Settings > Actions > General"

echo "Removing old rulesets"
for id in $(gh api "repos/$REPO/rulesets" --jq '.[].id'); do
  gh api -X DELETE "repos/$REPO/rulesets/$id" --silent
done

echo "Ruleset: main needs a pull request, passing CI, linear history"
gh api -X POST "repos/$REPO/rulesets" --silent --input - <<JSON
{
  "name": "main: pull request and CI required",
  "target": "branch",
  "enforcement": "active",
  "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
  "rules": [
    {"type": "deletion"},
    {"type": "non_fast_forward"},
    {"type": "required_linear_history"},
    {"type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": true,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": true
    }},
    {"type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": true,
      "required_status_checks": [{"context": "test (20)"}, {"context": "test (22)"}]
    }}
  ]
}
JSON

echo "Ruleset: only the repository admin can update main"
gh api -X POST "repos/$REPO/rulesets" --silent --input - <<JSON
{
  "name": "main: only admin can merge",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": $ADMIN,
  "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
  "rules": [{"type": "update"}]
}
JSON

echo "Ruleset: only the repository admin can create, move or delete release tags"
gh api -X POST "repos/$REPO/rulesets" --silent --input - <<JSON
{
  "name": "release tags: admin only",
  "target": "tag",
  "enforcement": "active",
  "bypass_actors": $ADMIN,
  "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}},
  "rules": [{"type": "creation"}, {"type": "update"}, {"type": "deletion"}, {"type": "non_fast_forward"}]
}
JSON

echo
echo "Done. Active rulesets:"
gh api "repos/$REPO/rulesets" --jq '.[] | "  " + .name + " (" + .enforcement + ")"'
