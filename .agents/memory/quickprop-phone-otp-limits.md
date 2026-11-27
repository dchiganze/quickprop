---
name: QuickProp Phone OTP Limits
description: Environment scope and privacy constraints for Twilio Verify send throttling.
---

Persist OTP send attempts before calling Twilio, identify phone numbers with a keyed hash rather than storing them, and count failed provider sends. Keep Fraud Guard enabled and never retry a blocked or failed send automatically.

**Why:** A provider failure still consumes a send attempt, and Twilio may be shared while Replit's development and production databases are separate.

**How to apply:** Enforce the per-phone cooldown and rolling window atomically in the server database. If development and production use the same Verify service, explain that independent counters can add together; do not introduce shared storage without discussing the tradeoff.

## RCS delivery

Twilio Verify can automatically upgrade eligible SMS OTPs to RCS; SMS remains the fallback. Availability depends on the destination's country, carrier, and device. Twilio's public documentation does not confirm whether Zimbabwe (+263) is currently supported.

**Why:** QuickProp requests the SMS channel, while Twilio may choose RCS for an eligible delivery. The mobile app cannot guarantee RCS by itself.

**How to apply:** Keep SMS as the request path unless Twilio's current guidance requires a service change. Confirm actual delivery from Verify logs, which distinguish “Code sent via RCS” from “Code sent via SMS”; avoid extra OTP sends solely to test availability.
