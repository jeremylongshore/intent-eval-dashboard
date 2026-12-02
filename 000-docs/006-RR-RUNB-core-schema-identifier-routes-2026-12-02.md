# Core schema identifier routes

The evals host serves the HTML predicate pages from `site-evals/`. Four
released Core predicates also declare machine-readable `$id` URLs ending in
`/v1.schema.json`. The Caddy snippet returns an HTTP 307 for those exact paths.
Each target is a named JSON file in a specific published npm version of Core.
The temporary redirect permits a reviewed update to a compatible kernel patch.
The schema definitions and their release provenance belong to Core.

## Resolving shared definitions

The four schemas in Core 0.12.1 reference definitions in
`https://github.com/jeremylongshore/intent-eval-core/schemas/v1/_common.schema.json`.
This is an absolute schema identifier. The GitHub URL does not serve a schema.
Validators should load `schemas/v1/_common.schema.json` from the same Core
release and register it under its own `$id` before loading a predicate schema.
Its JSON Pointer fragments then resolve against that local resource.
The four current schemas have no relative external references.

## Rollout

1. Review the immutable npm release and the four schema files, including their
   IDs and references. Compare the CDN bytes with the published tarball. Update
   the four explicit redirects and the route test together.
2. After merge, follow the ingress change procedure in intent-os
   `ops/ingress/README.md`. Capture the live Caddyfile and its hash. Install
   the reviewed snippet as `/etc/caddy/evals-schema-ids.caddy`. Inside the
   existing `evals.intentsolutions.io` block, import it immediately before
   `try_files`. Preserve the block's security headers and static file handler.
3. Validate the candidate full configuration as the Caddy service account.
   Compare the current configuration hash again before replacing it. Reload
   the service and check all four redirects from outside the host. Each final
   response must serve JSON matching the released file. Check the adjacent
   HTML predicate pages and a missing path.
4. For rollback, restore the backed-up configuration and prior snippet (if
   present), validate as the service account, reload and verify the prior HTTP
   behavior. Recheck the live hash before rollback to protect concurrent edits.
