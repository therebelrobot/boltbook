# boltbook — Deployment

One container, one volume, one port. The client and the API are served from the same process, so
there is nothing to co-ordinate.

Hostnames and ports in this document are **examples** (`boltbook.example.com`, `8080`). Put your
own in a local override that is not committed.

## Requirements

- Docker with Compose v2, on any host that can run a container (amd64 or arm64).
- A reverse proxy that terminates TLS, and somewhere to keep one directory of data.
- Nothing else. No database server, no cache, no message queue.

## Quick start

```sh
git clone https://github.com/therebelrobot/boltbook.git
cd boltbook
cp compose.yaml compose.override.yaml     # your hostnames, port and setup token go here
docker compose up -d
docker compose logs boltbook              # prints the setup token on first start
```

Put `BOLTBOOK_SETUP_TOKEN: 'pick-something'` under `environment` in the override. Open the URL,
claim the instance with that token and a passphrase (12+ characters), then **remove the token from
the override** and `docker compose up -d` again. The token is only honoured while no account
exists; leaving it set is harmless but pointless, and removing it keeps a secret out of your
environment. (A bare `.env` is not injected into the container; Compose only uses it for variables
the compose file references.)

## Environment

| Variable | Default | What it does |
|---|---|---|
| `BOLTBOOK_DATA_DIR` | `./data` | Where `boltbook.db` lives. In the image this is `/data`. |
| `BOLTBOOK_DB` | `<data dir>/boltbook.db` | The database file itself, if you want it elsewhere. |
| `BOLTBOOK_PORT` | `8080` | Listen port. |
| `BOLTBOOK_HOST` | `127.0.0.1` | Listen address. The image sets `0.0.0.0` so the port can be published. |
| `BOLTBOOK_COOKIE_SECURE` | `true` | Session cookie `Secure` flag. Keep `true` behind TLS; `false` is for local HTTP only. |
| `BOLTBOOK_TRUST_PROXY` | `false` | Take the client IP from `X-Forwarded-For` (set `true` behind a proxy). |
| `BOLTBOOK_PUBLIC_ORIGIN` | unset | The public URL. **Set it behind a proxy**: state-changing requests check `Origin` against it. |
| `BOLTBOOK_SESSION_IDLE_MINUTES` | `30` | Sign out after this much inactivity. |
| `BOLTBOOK_SESSION_MAX_HOURS` | `12` | Absolute session lifetime. |
| `BOLTBOOK_SETUP_TOKEN` | generated | Claims the instance once. Generated and logged if unset. |
| `BOLTBOOK_SCRYPT_N` | `131072` | Passphrase hashing cost. Only affects a *new* account. |

## Behind a proxy

The proxy terminates TLS and forwards to `127.0.0.1:8080`. Two things matter:

- `BOLTBOOK_PUBLIC_ORIGIN` must match the public URL **exactly** (scheme and host, no trailing
  slash). Every state-changing request is refused unless its `Origin` matches, which is what stops
  a cross-site form from writing to your stash.
- `BOLTBOOK_TRUST_PROXY=true`, so rate limiting sees the real client IP rather than the proxy's.

An access layer in front (an SSO gateway, an edge access layer, a client certificate) is worth
having even though boltbook has its own single-user sign-in: it keeps the login form itself off
the public internet. Two caveats when you add one:

- **The ACME/HTTP challenge must not be behind the access layer**, or certificate renewal fails —
  give the challenge path its own bypass application.
- A monitoring check needs either a bypass or a **service token**, or your uptime dashboard starts
  reporting the login page as up.

## Reaching it from elsewhere — a private network

The host is a box in a cupboard; you want the stash on your phone while you are out. The instinct is to
put it on the public internet behind a domain name, and that works — but it puts a login form on the
public internet too, and boltbook's sign-in is one passphrase for your whole stash.

The quieter answer is a **private network**: the host and your devices join an encrypted overlay, and
the only address anyone outside needs is one your devices already hold. Nothing is forwarded, no
DNS record points at you, and the box keeps its private address.

Two ways to build one; the second is a variant of the first.

### The mesh

A **mesh** is a WireGuard-based overlay: every device that joins gets a stable private address, and
the members can reach each other directly. This is the recipe to follow.

1. **Join the host to the mesh.** Install your mesh's client on the host and sign it in to the same
   account as your phone. The host now has a private address of its own; note it — your mesh calls
   it something like `100.64.0.10` or `boltbook` in the mesh's DNS.

2. **Give it a name.** Your mesh's DNS can carry a name for the host; call it
   `boltbook.example.com`. It resolves **inside the mesh only** — from outside, it does not exist,
   which is the point.

3. **Keep the app bound to the host.** The container publishes to the host's own interfaces; by
   default that is loopback only (`compose.yaml` binds `127.0.0.1:8080`), which is what you want. If
   your proxy runs on another host on the mesh, bind the mesh address instead:

   ```yaml
   # compose.override.yaml
   services:
     boltbook:
       ports:
         - '100.64.0.10:8080:8080'   # the host's mesh address, not its public one
   ```

   Nothing here needs to listen on the public interface.

4. **Let the proxy terminate TLS as usual.** The proxy's certificate must cover the mesh name —
   either a real certificate for `boltbook.example.com` (a public CA will not issue for a name that
   only exists in your mesh) or a private CA whose root you install on the devices that will use it.
   With a private CA, install the root on the phone; otherwise every request is a browser warning.

   ```caddy
   # Caddyfile
   boltbook.example.com {
       # A private CA, if the name only exists inside the mesh:
       tls /etc/mesh/boltbook.crt /etc/mesh/boltbook.key
       reverse_proxy 127.0.0.1:8080
   }
   ```

5. **Set the two settings that must match the URL you actually type:**

   ```sh
   # compose.override.yaml
   environment:
     BOLTBOOK_PUBLIC_ORIGIN: 'https://boltbook.example.com'
     BOLTBOOK_COOKIE_SECURE: 'true'
     BOLTBOOK_TRUST_PROXY: 'true'
   ```

   `BOLTBOOK_PUBLIC_ORIGIN` is compared **exactly** against the `Origin` header of every
   state-changing request. Write the mesh name there, the same string you type in the browser — a
   mismatch is the one thing that makes saving fail while reading works.

6. **Close the public interface.** If the proxy currently listens on the host's public address, bind
   it to the mesh address (or to `127.0.0.1` plus the mesh interface). There is no port forwarding
   and no public DNS to undo afterwards.

7. **Test it from the phone, on mobile data.** Open `https://boltbook.example.com`, sign in, and add
   a record — the add is what exercises the `Origin` check, so it is the thing to try, not just the
   list. The camera capture works the same way over the private network.

8. **Keep backing up.** The mesh changes how you reach the box, not what a backup is: see
   [Backing up](#backing-up) below.

The recipe does not weaken anything. boltbook's own sign-in stays (passphrase, optional
authenticator app), the passphrase still protects the whole stash, and an edge access layer in front
of the proxy stays in front of the proxy. `BOLTBOOK_COOKIE_SECURE` stays `true`, and
`BOLTBOOK_PUBLIC_ORIGIN` is set rather than left unset.

### The VPN variant

If you already run a VPN — on the router, or a small server of your own — the recipe is the same
with the VPN's address range in place of the mesh's:

1. Add the host and the phone as peers, and give the host a fixed address in the VPN's range.
2. Point the proxy's certificate and `BOLTBOOK_PUBLIC_ORIGIN` at that name, exactly as above.
3. Leave the public interface closed.

The only difference in practice is who runs the overlay: a mesh service does the peer discovery for
you, a VPN does not.

### Sync is not in v2 — and why

**boltbook does not sync between instances, and will not in v2.** That is a decision, not a gap, so
it is written down here rather than discovered later:

- The stash is **one file** (`boltbook.db`), and a multi-writer sync means conflict resolution on
  records that carry photos, prices, yardage and patterns. Two people cutting the last of the linen
  at the same moment is the hard case, and there is no good answer to it that is not "the person who
  synced last wins" — which loses cloth.
- A sync that merges two stashes *quietly* is worse than no sync. The honest operations are the ones
  that say what they did: a restore replaces, and says so.

What to do instead, today:

- **One instance, reachable from wherever you are.** This page is that answer.
- **A copy on the laptop** is an export (**Settings → Export**), which is a zip of the records and
  the files. It is a snapshot, not a live second copy, and restoring it **replaces** the other
  instance's records.
- **Two instances that both stay live** is not supported. If that is what you need, say so — it is
  a design question (merge on import is [#6](https://github.com/therebelrobot/boltbook/issues/6), and
  a real sync is larger than that), not a setting.

## Backing up

The database is the whole application state, and it is **plaintext** by design
([ADR 0001](adr/0001-no-encryption-at-rest.md)) — so a backup is a copy, not an export, and there
is no key to keep alongside it.

```sh
# From a checkout:
npm run backup -- ./backups

# From the container's volume (stop first so the WAL is settled):
docker compose stop boltbook
docker compose cp boltbook:/data/boltbook.db ./backups/boltbook-$(date +%F).db
docker compose start boltbook
```

The simplest durable answer is to copy the `${BOLTBOOK_DATA_DIR}` directory on a schedule, with
the container stopped or right after a `wal_checkpoint`. Keep the copy wherever you keep the
records themselves, and note that anyone with the file reads the whole stash.

There is also a portable export — **Settings → Export** or `GET /api/export` — which is a zip of
`boltbook.json` plus the photo and pattern-file entries, with credentials excluded. Restoring it
(**Settings → Restore**, or `POST /api/import?mode=replace`) **replaces every record** on the
instance — tags, views, photos and pattern PDFs included — and never touches the account or this
instance's own audit log. If you want to be careful, take an export of the current state first — it
is one click.

**Settings → Merge an export** (`POST /api/import?mode=merge`) is the other half: it *adds* an
export without discarding what is here. The export wins on a record with the same id, tags are
unioned, and a record you deleted here stays deleted. Two boxes never share ids, so merging two
stashes brings both sets of records rather than one set of updates — which is the point, and also
why the merge tells you what it added.

## Upgrading

```sh
docker compose pull
docker compose up -d
```

Migrations run on start, inside a transaction. They only ever add; a downgrade is not supported, so
take a backup before a jump across major versions.

## Without Docker

```sh
npm ci
npm run build
BOLTBOOK_SETUP_TOKEN=pick-something npm start
```

Node 26 LTS or newer (`.nvmrc` pins the exact patch). This is how the client is developed:
`npm run dev` (server) and `npm run dev:client` (Vite client) in two terminals, with the Vite dev
server proxying `/api` to the running server.
