---
name: QuickProp Agent Network
description: WhatsApp Business is connected; live bot messaging still depends on Meta webhook configuration.
---

The Replit WhatsApp Business connection can send Graph API messages, but inbound delivery requires a public Meta webhook verified with the Meta App Secret and a shared verification token. Downloading inbound media from Meta's Lookaside host also requires a server-side WhatsApp media access token; the connector proxy does not fetch those file bytes.

**Why:** Meta sends inbound messages only to a configured webhook, signs them with the app secret, and requires an access token to download media. The connected integration alone does not complete those inbound steps.

**How to apply:** Keep WhatsApp routes fail-closed until the webhook secrets are configured. Use the connected integration for replies, the separate media token only for attachment downloads, and keep the Agent Network review-and-confirm step before saving any listing or buyer requirement.

When checking a WABA's app subscription in Graph API Explorer, query `/{WABA_ID}/subscribed_apps` with the numeric WABA ID and no curly braces; do not substitute the phone-number ID.

**Why:** Graph API treats placeholder braces as literal parts of the object ID, which can produce an object-not-found error even when the user has full WABA access.

**How to apply:** If `/subscribed_apps` returns an object-not-found error, check the request path for leftover braces before changing permissions or tokens.
