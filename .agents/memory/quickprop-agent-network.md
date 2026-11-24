---
name: QuickProp Agent Network
description: WhatsApp Business is connected; live bot messaging still depends on Meta webhook configuration.
---

The Replit WhatsApp Business connection can send Graph API messages, but inbound delivery requires a public Meta webhook verified with the Meta App Secret and a shared verification token. Downloading inbound media from Meta's Lookaside host also requires a server-side WhatsApp media access token; the connector proxy does not fetch those file bytes.

**Why:** Meta sends inbound messages only to a configured webhook, signs them with the app secret, and requires an access token to download media. The connected integration alone does not complete those inbound steps.

**How to apply:** Keep WhatsApp routes fail-closed until the webhook secrets are configured. Use the connected integration for replies, the separate media token only for attachment downloads, and keep the Agent Network review-and-confirm step before saving any listing or buyer requirement.

The QuickProp WhatsApp bot is only for licensed agents.

**Why:** The user stated this audience boundary.

**How to apply:** Treat bot commands and collaboration-listing discovery as agent-only. Keep access tied to a licensed agent profile and do not expose agent collaboration inventory through a public or buyer flow.

Single buyer searches from text, voice notes, or one-item attachments should return matching Agent Network listings immediately without saving a buyer requirement. Search expansion is user-controlled; explicit messages prefixed “Buyer requirement:”, requests containing buyer contact details, and multi-item uploads stay in the review flow.

**Why:** The user confirmed this bot behavior after seeing the review screen interrupt a property search.

**How to apply:** Show active open-to-collaboration results immediately, including the sender's own eligible listings; omit collaboration-request actions on the sender's own properties. Let the agent send revised criteria if they want to broaden the search.

For WhatsApp discovery, use the shared property's `collaborationEnabled` value from Office/mobile “Open to collaboration”; do not require `networkEnabled`, which is a separate Agent Network opt-in. Include the sender's own eligible listing in direct search results.

**Why:** A live listing had `collaboration_enabled=true` but `network_enabled=false`, so the bot's old filter omitted a valid property.

**How to apply:** Query the same shared properties table used by Office and mobile, filtered by collaboration opt-in and active availability. Do not create a second sync flag or manual toggle for the bot.

To subscribe the production app to a WABA, use Graph API Explorer with `POST /{WABA_ID}/subscribed_apps`. The numeric QuickProp ID in Business Settings → Messaging accounts is the WABA ID; a successful response is `{"success":true}`. The webhook's `messages` field must also be subscribed.

**Why:** Meta's `subscribed_apps` edge is an action; GET is not the way to create the subscription, and the `selected_asset_id` in a Business Settings URL may not be the WABA ID.

**How to apply:** Confirm the account ID in Business Settings, use POST with a token that has `whatsapp_business_management` and WABA access, then test with a new inbound message. Avoid sharing access-token screenshots.
