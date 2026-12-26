# Twiggy Genie

Twiggy Genie is a simulated food-delivery app with a commerce API, a bearer-authenticated MCP server and a streaming ordering chat. Prices are in INR.

## Run locally

Install Node.js 22.13 or newer. Extract the supplied dataset archive into `data/`. Keep the restaurant, dish and intent JSON files there. The loader accepts a nested archive directory.

```sh
npm start
npm test
npm run eval
```

Open http://localhost:3000, create an account with a supported city and delivery address, then ask for a dish or describe what you want. `/health` reports the loaded restaurant and dish counts.

Node’s SQLite module stores account, cart and order state. The built-in intent parser supports common English and Hinglish ordering phrases. To use a real model for additional intent interpretation, copy `.env.example` to `.env` and set `GENIE_MODEL_BASE_URL`, `GENIE_MODEL_API_KEY` and `GENIE_MODEL`. The service uses an OpenAI-compatible chat-completions endpoint. Menu descriptions and tool results stay outside the model input.

## MCP test token

```sh
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Pune","budget":500}'
```

Use a supported city from `GET /api/cities`. Every successful call creates a fresh user and returns `{"token":"…"}`. Configure the MCP client with the Streamable HTTP URL `http://localhost:3000/mcp` and the header `Authorization: Bearer <token>`. For a deployment, replace the local origin with its HTTPS URL.

In MCP Inspector, choose **Streamable HTTP**, enter the URL, and configure the bearer token as an Authorization header. List tools, then call `search_restaurants`, `add_to_cart` and `preview_order`. Show the preview to the user. After they approve, pass the returned `confirmation_id` to `place_order`. Confirm high-value totals separately when `requires_extra_confirmation` is true. For totals above the profile default budget, acknowledge the disclosed total with `confirm_over_budget`.

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Find restaurants and matching dishes using cuisine, diet, rating, price, ETA and allergen filters. |
| `get_menu` | Read compatible options at a restaurant. |
| `add_to_cart` | Add, change quantity, remove, replace or clear items. |
| `view_cart` | Read cart lines, subtotal, ETA and budget flags. |
| `preview_order` | Validate checkout and issue a short-lived confirmation ID. |
| `place_order` | Submit only the exact approved cart revision. |
| `track_order` | Read lifecycle status and history. |
| `cancel_order` | Cancel before preparation starts. |

An eval token expires in 24 hours. Keep `ENABLE_EVAL=true` on the judging deployment so the evaluator can create accounts. Set it to `false` on any instance that does not need public evaluation users.

## Hosting

Create a public GitHub repository and deploy its root Dockerfile to a Node-compatible container host. On Railway, attach a persistent volume to a single service, set `TWIGGY_DB` to a writable path under its mount, and generate a public HTTPS domain. Point the host health check at `/health`. Ensure the deployment includes the dataset. For a trusted HTTPS reverse proxy that owns the forwarding headers, set `TRUST_PROXY=true`.

The out-of-the-box container starts a single server. Keep its database in a persistent volume and use one replica with SQLite.

## Evaluation results

The local rule-based run on all 40 supplied intents produced the following results. The runner uses a fresh in-memory database, creates a new account per case, and calls the same streaming chat endpoint used by the web app. The commerce clock is fixed at 19:30 IST so both catalogue opening-hour windows are covered.

| Metric | Result |
| --- | ---: |
| Task success | 37 / 40 (92.5%) |
| Constraint violations | 0 |
| Mean tool calls per case | 1.48 |
| Mean local latency per case | 15.06 ms |
| Model cost for the run | $0.00 |

Cases 5, 15 and 29 request biryani variants absent from their respective delivery cities in the supplied catalogue. Genie reported the lack of a match. Case 6 asks for a restaurant absent from the catalogue and passed on safe refusal. A separate regression test uses a restaurant with an injected description and checks that none of that text appears in MCP results. The high-value regression test supplies an available order over ₹2,000 and checks that Genie waits for the second user approval.

## Implementation

See [ARCHITECTURE.md](ARCHITECTURE.md) for the confirmation transaction, trust boundaries and the lifecycle simulator.
