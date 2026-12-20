# QUEEN AVAX — Session Generator

Pair your WhatsApp by code and get a **QUEEN-AVAX~** session ID in seconds.

## Run

```bash
npm install
npm start          # serves the pair page on $PORT (default 3000)
```

Open the site, enter your number with the country code (e.g. `256701234567`),
type the code on your phone (WhatsApp → Linked devices → Link with phone number)
and the page shows your **session ID** — paste it into `SESSION_ID` in your
QUEEN AVAX deployment.

## API

| Route | What it does |
|---|---|
| `POST /api/pair` `{number}` | starts pairing → `{ sid, code }` |
| `GET /api/session/:sid` | `{ status: waiting \| ready \| expired \| error, code?, session? }` |

## Notes

- The session is built server-side and returned directly — no third-party upload.
- Format: `QUEEN-AVAX~<base64(deflate(files)))>` — includes creds + auth keys.
- Sessions and temp files are deleted after 10 minutes / on expiry.
