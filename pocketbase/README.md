# Apex server (PocketBase)

One PocketBase binary holds every Apex suite collection and every uploaded file.
The browser apps hold no secrets: they know only the server address, and the
session token belongs to the person signed in on that device.

## Start it

```bash
bash pocketbase/setup.sh
```

The script downloads PocketBase, applies `pb_migrations/`, prints the localhost
and LAN addresses, and serves on `0.0.0.0:8090`.

Then open ApexOS → **Server settings** and pick the address that matches the
device:

| Device | Address |
| --- | --- |
| The computer running the server | `http://127.0.0.1:8090` |
| Phone or laptop on the same Wi-Fi / hotspot | `http://<lan-ip>:8090` |
| Remote | `https://your-domain` (put PocketBase behind a TLS proxy) |

Create the first admin account:

```bash
cd pocketbase
./pocketbase superuser create you@example.com 'a-long-password'
```

The dashboard is at `http://127.0.0.1:8090/_/`. App accounts are separate: use
the **Create account** button on the Apex sign-in card, or the dashboard's
`users` collection.

## Collections

`pb_migrations/1734000000_apex_suite.js` creates everything below. `./pocketbase
migrate up` applies it; `migrate down` removes it.

### `users` (auth, built in, extended)

| Field | Type | Use |
| --- | --- | --- |
| `email`, `password` | built in | sign-in |
| `display_name` | text | shown name |
| `handle` | text | `@handle` |
| `last_seen` | date | online dot (green under 90 s) |
| `avatar` | file | optional profile photo |

### `rooms`

| Field | Type | Use |
| --- | --- | --- |
| `title` | text | group name or the other person's name |
| `kind` | select `dm` / `group` | room type |
| `members` | relation → users (multi) | who can see it |
| `created_by` | relation → users | owner |
| `typing` | json | `{ userId: timestamp }`, expires after 5 s |
| `last_text`, `last_at` | text, date | conversation preview |

### `messages`

| Field | Type | Use |
| --- | --- | --- |
| `room` | relation → rooms | conversation |
| `author` | relation → users | sender |
| `text` | text | message body |
| `attachment` | file (10 MB) | photo, video, audio or document |
| `attachment_type` | text | mime type for playback |
| `read_by` | json | user ids that opened the message |
| `client_id` | text | offline queue de-duplication |

### `posts` / `comments`

| Field | Type | Use |
| --- | --- | --- |
| `author` | relation → users | writer |
| `text` | text | body |
| `media` | file (50 MB) | photo or video |
| `kind` | select `text` / `image` / `video` | renderer |
| `likes` | json | user ids that liked |
| `post` | relation → posts (comments) | parent post |

### `transactions` (credits ledger)

| Field | Type | Use |
| --- | --- | --- |
| `from_user`, `to_user` | relation → users | parties |
| `amount` | number, integer, min 1 | hundredths of a credit (`1250` = 12.50) |
| `kind` | select `transfer` / `escrow` / `release` / `refund` / `topup` | entry type |
| `status` | select `settled` / `held` / `released` / `cancelled` | state |
| `note`, `ref` | text | reason and link to the escrow row |
| `client_id` | text | offline queue de-duplication |

Balances are computed from the rows, never stored: funded + settled in − settled
out − held out. There is no admin "set balance" field, so the history always
explains the number.

A new account starts at zero, so the Ledger has an **Add credits to my account**
button. It writes a real `topup` row, which shows in the audit history like any
other entry. If you want funding to be admin-only, delete that button and remove
`topup` from the `kind` values - then only rows you create in the dashboard can
add credits.

### `files`

| Field | Type | Use |
| --- | --- | --- |
| `owner` | relation → users | uploader |
| `name` | text | original file name |
| `file` | file (100 MB) | the bytes on the server disk |
| `folder`, `size`, `mime` | text, number, text | listing |
| `shared` | bool | visible to every signed-in member |

## Rules (who can do what)

| Collection | List / view | Create | Update | Delete |
| --- | --- | --- | --- | --- |
| `users` | signed in | open sign-up | own record | no one |
| `rooms` | members | owner | members | owner |
| `messages` | signed in | author only | signed in (needed for `read_by`) | author |
| `posts` | signed in | author only | signed in (needed for likes) | author |
| `comments` | signed in | author only | author | author |
| `transactions` | participants | sender | participants | no one |
| `files` | owner or `shared` | owner | owner | owner |

## Security notes

- **No secret is in the frontend.** The API key style of paste is not needed:
  PocketBase sessions are per user and expire.
- Anyone who can reach port 8090 and has the URL can see the sign-in page. For
  open sign-up, that means anyone on the hotspot can make an account. After you
  create your people, set `users.createRule` to `null` in the dashboard.
- The ledger is honest bookkeeping between trusted people, not a bank. PocketBase
  rules stop other users from writing your rows, but there is no server-side
  money engine. If you need hard enforcement later, add a PocketBase hook in
  `pb_hooks/` that checks balances before allowing a `transactions` create.
- Put the server behind HTTPS (Caddy, Nginx or a Cloudflare Tunnel) before you
  expose it beyond your own network.

## Backup and move

Everything lives in `pocketbase/pb_data/`. Stop the server, copy that folder, and
the whole suite (accounts, messages, files, ledger) moves with it.

```bash
# quick backup
cd pocketbase && tar czf apex-backup-$(date +%F).tar.gz pb_data
```
