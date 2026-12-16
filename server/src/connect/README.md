# AlABER Connect backend

This slice provides tenant-scoped manual WhatsApp connection settings, encrypted secret storage, safe store URL validation, Meta webhook verification/event deduplication, and an optional fail-closed assistant.

**Not implemented intentionally:** WhatsApp broadcasts and the abandoned-cart scheduler. They require a durable queue/scheduler (for example Redis) and delivery/retry policy; they are a future extension, not reported as complete here. OAuth is also exposed only as the `oauthReady` capability flag until Meta App ID, App Secret, and redirect URI are configured.

Secrets are AES-256-GCM encrypted with `WHATSAPP_ENCRYPTION_KEY`; status and save responses never include access tokens or store API keys.

Outbound HTTPS requests use the shared egress policy in `server/src/security/egress-policy.ts`: public-address classification, DNS pinning to the TLS socket, no automatic redirects, request deadlines, and bounded request/response bodies. `LLM_COMPATIBLE_ENDPOINT` is disabled for outbound calls unless its exact hostname is listed in the comma-separated `LLM_ALLOWED_HOSTS`. The connector also requires an exact hostname in `EXTERNAL_CONNECTOR_ALLOWED_HOSTS`; wildcards are not supported. Meta requests are restricted to `graph.facebook.com`. Empty allowlists fail closed; do not put credentials or URL paths in these host lists.

`storeApiUrl` remains a public HTTPS URL entered by a company manager and is checked with a bounded HEAD request before saving. It is not used as an API destination elsewhere in this repository. No live external provider tests run in CI.
