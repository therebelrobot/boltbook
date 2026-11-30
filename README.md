# boltbook

**Every bolt, every pattern, in one book.**

A self-hosted fabric-stash and sewing-pattern library: catalogue the fabric, patterns, thread,
notions and tools you already own, keep the details that matter — yardage, fibre, colour, size
range, what you have made from it — and find what you have when a new project starts.

Local-first, no account, runs on your own box. Mobile-first: designed for the phone at the shelf.

## Screenshots

| | | |
|---|---|---|
| ![Sign in](docs/screenshots/01-sign-in.png) | ![The stash](docs/screenshots/02-stash.png) | ![Adding a fabric](docs/screenshots/03-add-fabric.png) |
| **Sign in** — one person, one passphrase | **The stash** — remaining yardage at a glance | **Adding a fabric** — camera-first, every field skippable |
| ![Patterns](docs/screenshots/04-patterns.png) | ![Projects](docs/screenshots/05-projects.png) | ![Allocation](docs/screenshots/06-project-allocation.png) |
| **Patterns** — the library you already own | **Projects** — what you are making | **Allocation** — shortfalls and too-narrow fabric, named before you cut |
| ![Search](docs/screenshots/07-search.png) | ![Settings](docs/screenshots/08-settings.png) | ![Imperial](docs/screenshots/09-stash-imperial.png) |
| **Search** — across fabric, patterns, thread and tools | **Settings** — units, authenticator, activity | **Imperial** — lengths read in yards and inches |
| ![Tagging](docs/screenshots/10-fabric-tags.png) | ![Views](docs/screenshots/11-pattern-views.png) | ![Pattern PDF](docs/screenshots/12-pattern-pdf.png) |
| **Tagging** — one vocabulary, offered as chips | **Views and yardage** — what each view of a pattern takes | **Pattern PDF** — the file belongs to the pattern, with its page count and preview |
| ![Labels](docs/screenshots/13-labels.png) | ![Location](docs/screenshots/14-location.png) | ![Labels printed](docs/screenshots/15-labels-printed.png) |
| **Labels** — one QR per storage location, with what is in it | **Location** — a scanned label opens every record in that bin | **Labels, printed** — 2 × 5 on A4 or Letter, at 100% |
| ![Tiled print](docs/screenshots/16-tiled-print.png) | ![Patterns on a phone](docs/screenshots/17-patterns-mobile.png) | ![Scan an envelope](docs/screenshots/18-scan-review.png) |
| **Tiled print** — a pattern at full size, marks and a 50 mm check | **Patterns on a phone** — the thumbnail says a PDF is attached | **Scan an envelope** — the photo is read on the device; the fields are prefilled for review |
| ![What it read](docs/screenshots/19-scan-details.png) | ![Saved](docs/screenshots/20-scan-saved.png) | |
| **What it read** — confidence, view letters and the raw text; nothing saves until you do | **Saved** — the pattern and its views, with the fields it read | |

## Where it fits

`boltbook` is the companion to [dressform](https://github.com/therebelrobot/dressform), and they
do different jobs:

| | job |
|---|---|
| **dressform** | draft and design a pattern — 2D flat sheet, emitted FreeSewing source, 3D drape and fit |
| **boltbook** (this) | keep what you already own — the stash and the pattern library |

boltbook is **not** a drafting tool. It never draws a piece or drafts a garment. It records the
fabric on the shelf and the patterns in the box, and answers the question a project starts with:
*do I already have this?*

## What it does

- **Fabric** — fibre, weight, colour, print, yardage (remaining and bought), width, source, care,
  location, photos. The remaining yardage comes off the bolt when a project is finished, so what
  is left is always the current length.
- **Patterns** — brand, number, format, size range, difficulty, category, plus **views**, each
  with its own yardage requirements and notions — all editable in the client.
- **Pattern PDFs** — a pattern owns **one or more PDFs** (25 MB each), each with a page count and
  a first-page thumbnail; open one in a tab, export them with the records, or **print one tiled**
  across A4 or Letter at 100% with overlap, registration marks and a 50 mm scale check.
- **Instructions** — an ordered step list per pattern, with optional section headings, editable
  in place and read in order on the pattern's detail screen.
- **Scan an envelope** — photograph a pattern envelope; a **local WASM OCR model** reads it in the
  browser. Brand, number, name, size range, format, category and view letters are prefilled for
  review, with the raw text and a confidence. The **reading** runs on your device and nothing leaves
  it; the photo itself is kept as the pattern's cover on your own instance, and nothing is saved
  until you press Save.
- **Pattern capture** — a pattern starts from a **photo, a PDF or a URL**, and the artifact is kept:
  the photo becomes the cover, the PDF one of the owned files. A pasted URL is read on your
  instance behind a guard that refuses anything inside your own network.
- **Storage labels** — a printable sheet of QR labels, one per location. Scanning one opens a
  location screen listing every fabric, thread, notion and tool in that bin.
- **Tags** — one vocabulary shared by every record, filterable, and searchable.
- **Thread** and **tools** as first-class records — thread with brand, colour code, fibre, spools
  and metres left; tools with a category and a needs-attention flag.
- **Notions** — the counted things: buttons, zippers, elastic, trims and pre-cut packs. Lining,
  interfacing and the rest are **fabric with a role**, not notions, so they keep a length and the
  yardage meter.
- **Cuts** — a fabric is the cloth; the pieces you cut from it are **cuts**, each with its own
  remaining length, price and pre/post-wash measurement. A 3 m bolt and a 2 m remnant of the same
  linen are one record with two cuts, and a project names the cut it took.
- **Projects** — allocate fabric, thread and notions to a pattern view, and the **shortfall**
  readout names what is short (remaining minus what other live projects reserve) and what is too
  narrow, before you cut. The **shopping list** turns that into something you can act on.
- **Search** across fabric, patterns, thread, tools, notions and projects, ranked — with a second
  pass over the tags. Projects come last on purpose: they are what you did, not what you have.

## Units

**Storage is metric** — integer millimetres, metres — and nothing is lossy. The interface shows
and accepts either metric or imperial (fabric in yards, width in inches, thread in yards), chosen
in Settings and remembered on the device; the default follows the browser locale.

Scripts can do the same over the API: `?units=imperial` renames each measure to its unit-suffixed
form (`lengthMm` → `lengthYd`, `widthMm` → `widthIn`) and converts it, and writes accept those
names back. See `docs/technical-design.md` §5.

## Print

- **Storage labels** — **Settings → Print storage labels**. Choose the locations, A4 or Letter,
  and print at **100% / actual size** with margins off. Each label is 88 × 46 mm; the QR opens that
  location in boltbook.
- **A pattern at full size** — open the pattern → **Pattern PDF** → **Print tiled**. Choose A4 or
  Letter, 200–400 dpi and the overlap, then print at **100% / actual size** with margins off. The
  sheets overlap by 10 mm by default; the corner marks line up when taped in order, and the first
  sheet carries a 50 mm scale-check square.

## Scan an envelope

**Patterns → Scan an envelope.** The photo is downscaled and EXIF-stripped in the browser, then read
by a local Tesseract **WebAssembly** worker — no upload and no third-party OCR. The suggested
fields, the raw text and the confidence are shown for review; low confidence is called out, and the
view letters it finds become views when you save. It never auto-saves. The first scan loads about
10 MB of engine and English model; later scans use the browser cache.

## Run it

**Docker (the intended way):**

```sh
git clone https://github.com/therebelrobot/boltbook.git
cd boltbook
cp compose.yaml compose.override.yaml     # your hostname, port and setup token
docker compose up -d
docker compose logs boltbook              # prints the setup token on first start
```

Or, without Compose:

```sh
npm run docker:build
npm run docker:run
```

**From source:**

```sh
npm install
npm run build
BOLTBOOK_SETUP_TOKEN=pick-something npm start   # prints the token, then claim it in the browser
```

The server serves the built client and the API on one port. Without `BOLTBOOK_SETUP_TOKEN` it
generates one and prints it; the token is only used to claim the instance the first time.

To try it with demo data:

```sh
BOLTBOOK_URL=http://127.0.0.1:8080 BOLTBOOK_SETUP_TOKEN=<token> \
BOLTBOOK_PASSPHRASE='at least twelve characters' node --import tsx scripts/seed-demo.ts
```

Configuration is environment-only; every variable is in
[`docs/deployment.md`](docs/deployment.md), along with the reverse-proxy shape, backups and
upgrades. The short version: `BOLTBOOK_DATA_DIR`, `BOLTBOOK_DB`, `BOLTBOOK_PORT`, `BOLTBOOK_HOST`,
`BOLTBOOK_COOKIE_SECURE`, `BOLTBOOK_TRUST_PROXY`, `BOLTBOOK_PUBLIC_ORIGIN`,
`BOLTBOOK_SESSION_IDLE_MINUTES`, `BOLTBOOK_SESSION_MAX_HOURS`, `BOLTBOOK_SETUP_TOKEN`,
`BOLTBOOK_SCRYPT_N`.

**Lost the passphrase?** There is no recovery code — nothing is encrypted, so there is no key to
recover. `npm run reset-passphrase -- --yes` clears the account (your records are untouched),
then claim the instance again with the setup token.

## Export and backup

- **Settings → Export**, or `GET /api/export`, gives one zip: `boltbook.json` with every record,
  `photos/` with the image files, and `pattern-files/` with the owned pattern PDFs and their
  thumbnails. Credentials are never in it.
- **Settings → Restore**, or `POST /api/import?mode=replace`, puts an export back. It replaces
  every record — tags, views, photos and pattern PDFs included — so take an export first if you
  are unsure. Your account and this instance's audit log are left alone.
- **Settings → Merge an export**, or `POST /api/import?mode=merge`, adds an export *without*
  discarding what is here: the export wins on a record with the same id, tags are unioned, and a
  record you deleted here stays deleted. The merge says what it did.
- `npm run backup -- ./backups` settles the write-ahead log and copies `boltbook.db`. The copy is
  plaintext by design, so any SQLite tool can read it.

## Status

**v1 complete — M1–M7. v2a–v2c built — multiple pattern PDFs, instructions, storage labels, tiled
printing, local envelope OCR and read-only detail screens.** The backend, the client, and shipping
are all real:

- **Server** — fabrics (with photos and **cuts**, the pieces a cloth is cut into), patterns with
  views, requirements, instructions and owned PDFs, notions, thread and tools, tags, projects with
  allocation and the shortfall rule, FTS5 search across the six indexed entities (plus a pass over
  the tags), distinct storage locations for the label sheet, single-user auth in the house model, an
  audit log, and a one-zip export.
- **Client** — React + Vite, mobile-first: bottom navigation, camera-first fabric capture with
  client-side downscale and EXIF stripping, drag-to-dismiss sheets, delete with undo, the yardage
  meter, tags, the pattern views/requirements editor, the instructions editor, a per-device
  metric/imperial choice, the pattern PDF cards with client-rendered thumbnails, the location
  screen, the QR label sheet, the tiled print preview, read-only detail screens for every entity,
  and **local envelope OCR** (Tesseract WASM in a worker, no upload) with a review-before-save flow.
  All verified in a real browser (the screenshots above), at desktop and phone widths; an A0 fixture
  prints to 25 A4 pages with the 50 mm check, a printed label QR decodes back to its location URL,
  and an envelope scan prefilled and saved with its view letters.
- **Ship** — a multi-stage Docker image with no `node_modules` in the runtime layer, `compose.yaml`,
  CI that typechecks/builds/tests and builds both architectures, and a GHCR publish workflow with
  provenance and an SBOM. The image was built and run: it serves the client and the static assets
  and reports healthy; the v1 ship run verified claim, volume persistence and restart. The build
  stage now copies `scripts/`, runs the pdf.js and Tesseract asset copy, and asserts the
  worker/WASM/model files are in `dist/`.

354 tests, `tsc` clean, `npm audit` clean on Node 26 LTS.

**Built since:** a shopping list from a project's shortfall, tag hygiene (rename, merge, delete
unused), photos on every record, costing (per currency), read-only detail screens, crop and rotate,
**cuts** — one cloth, several pieces, each with its own price and pre/post-wash lengths — colour
swatches with a photo reader, white balance across a fabric's photos, a **role** on fabric (lining,
interfacing), search across notions and projects, **pattern capture** — a pattern starts from a
photo, a PDF or a URL, and the artifact is kept — **multiple PDFs per pattern**, an ordered
**instructions** list, an optional BYOK **step extraction from a PDF**, and read-only detail
screens for patterns and projects. See [`docs/v2-plan.md`](docs/v2-plan.md).

**Not yet:** importing from a Threadloop or Stash Hub export, merge import, an optional
off-by-default assisted-import path, and **sync** — a stated non-goal for v2, with the reason
written down in [`docs/deployment.md`](docs/deployment.md). The remote-access recipe is
[documented](docs/deployment.md#reaching-it-from-elsewhere--a-private-network).

## Docs

| Document | Owns |
|---|---|
| `docs/product-brief.md` | why this exists, the scope, v1 vs v2 |
| `docs/technical-design.md` | modules, the data model, the seams, the plan |
| `docs/design-brief.md` | how the client looks, moves and feels |
| `docs/deployment.md` | running it, the environment, proxies, backups, upgrades |
| `docs/v2-plan.md` | what comes after v1: scoped, costed, ordered |
| `docs/adr/0001-no-encryption-at-rest.md` | the decision, and what it costs |

## License

[Unlicense](LICENSE) — public domain.
