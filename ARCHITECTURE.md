# Twiggy architecture

```text
MCP-capable assistant ── Bearer + Streamable HTTP ───────┐
Genie browser ────────── HTTP/SSE ── Orchestrator ├── Tool schemas ── Commerce rules ── SQLite
REST clients ─────────── Bearer + JSON ──────────────────┘                         │
                                                                          Catalogue JSON
```

Genie calls the same schema-validated tool dispatcher used by the remote MCP endpoint. Its deterministic intent parser recognizes explicit checkout consent separately from the assistant's interpretation of menu searches. An optional model can classify an ambiguous user request. Code validates its suggestions and retains control of side effects.

## User isolation and checkout

Signup stores a randomly salted scrypt password hash. Sessions and confirmations use opaque random secrets with only a digest in SQLite. Data queries use the authenticated user ID, and the server rejects unknown, expired or revoked tokens.

Each cart carries a revision and optional stricter order constraints. A preview validates the cart and issues a short-lived ID for that revision and user. The order transaction checks that the ID is unspent, hasn't expired and still refers to the current revision. It reevaluates restaurant availability, diet and allergens, totals, delivery constraints and spend flags. In that transaction, it consumes the ID, inserts the order and clears the cart. Concurrent requests cannot consume the same approval twice.

Genie holds the confirmation ID in its server-side conversation state. It displays the total and waits for an explicit affirmative user turn. For orders above ₹2,000 it asks again on a separate turn. External MCP clients can receive the preview ID and approval flags, then attest to the approval they obtained. A bearer credential by itself cannot prove who spoke an affirmative reply in a third-party client.

## Catalogue and delivery

The seed loader indexes the supplied catalogue in memory. The catalogue adapter restricts outputs to the fields needed by the tools, which keeps restaurant descriptions and their embedded text out of tool results and model input. The commerce implementation filters and revalidates every selected dish. If a user lists an allergen, dishes with unknown allergen metadata are excluded.

The ETA is dish prep time plus travel time. The route estimate multiplies straight-line distance by 1.2, applies a simulated speed of 20 km/h and uses a minimum four-minute travel time. When latitude and longitude are not provided by an account, the city center is the origin. Per-restaurant distance in the catalogue is a fallback. If distance is unavailable, time-bound searches exclude the result.

Order status is derived from the persisted placement time, advancing every 15 seconds through PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED. Restarting the server preserves the order timeline. Cancellation is an explicit terminal state and is accepted before preparation. The SSE endpoint emits new status snapshots as they become visible.

## Walkthrough

- A confirmation ID lives in code because only the transaction can compare it to the latest cart revision and consume it once.
- Genie asks one question when a request lacks a dish, cuisine or constraint, or when a cart edit matches multiple lines. A fully specified search can go directly to the tool. An order still pauses at the preview.
- The first dataset run caught a named-restaurant request without a cuisine falling back to a generic question. Genie now keeps the requested restaurant in its search. If the name is absent from the user's city, it asks which restaurant to try instead. The final result was 37 of 40 with zero constraint violations.
