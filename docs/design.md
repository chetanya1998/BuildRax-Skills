# Design model (`buildrax design`)

A system-design view of the scanned repository, built deterministically from the model and its
side files (function index, rationale, research). No AI and no network. It lives in
`@buildrax/design`, a pure, browser-safe package, so the viewer can compute the same view.

Every element, relationship, concept and check carries a provenance label: **from code**, **from
config**, **documented**, **researched**, **inferred** (a rule drew a conclusion the files do not
state outright) or **AI inference, unverified** (only for reviews imported from your agent).

## C4 projection

| Level        | Elements                                                                                                                                                                           | Built from                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| 1 Context    | the system; **API clients** and **Web users** when endpoints or pages exist (inferred: who they are is not in the code); external services (payments, email, LLM, messaging, auth) | routes, infrastructure nodes      |
| 2 Containers | workspace packages, plus top-level folders that serve endpoints or consume queues; databases, caches, storage, search and queues                                                   | packages, routes, data operations |
| 3 Components | the folders inside each container (single-folder chains like `src` are skipped), plus the container's other files                                                                  | module tree                       |
| 4 Code       | files and functions (`buildrax fn`)                                                                                                                                                | function index                    |

- Container kinds: `app` (serves endpoints or pages), `worker` (consumes a queue), `service`
  (deployed through compose but neither), `library` (imported by other containers), else `app`.
- Component tags: `endpoints`, `pages`, `data access`, `messaging`, `worker`, `models`, `tests`.
- Relationships aggregate model edges: imports between containers or components, proven reads,
  writes, publishes and consumes (labelled with tables and queues), `uses` for client libraries,
  and endpoint or page counts from people.
- Deployment: compose services are tied to the container they build (`meta.buildContext`, from
  `build:`); other compute and hosting nodes are listed as deployment not tied to a folder.

## Concepts

A fixed catalogue of system-design concepts, each with a plain-language summary written once
for every repo, and a detector over evidence: HTTP API, pages, GraphQL, typed RPC, webhooks,
health checks, relational and document databases, ORM models, migrations, cache, **cache-aside**
(a function that reads the cache, then the database, then writes the cache, from the function
index), object storage, search, message queues, background workers, event streaming, monorepo,
shared libraries, endpoint-over-data-access layering, circular imports, containers,
orchestration, infrastructure as code, managed platforms, load balancers, multiple instances,
CDN, payments/email/LLM/auth providers, authentication libraries, input validation, rate
limiting, structured logging, tracing and metrics, error tracking, retries, circuit breakers,
feature flags, automated tests and static typing.

Package-based concepts match exact package names (or scopes such as `@opentelemetry/`) that the
code imports. Each hit lists where it shows up, evidence lines, and the decision records or doc
sections (rationale index) that name those places.

## NFR scorecard

Checks in seven categories: Reliability, Scalability, Performance, Security, Observability,
Maintainability, Data. Each is **present** (found, with evidence), **absent** (a static scan did
not see it; it may exist in a form the scan cannot recognise), **risk** (a problem was found, with
evidence) or **unknown** (needs `buildrax research --online`). Counts per category, never a grade.

Risk checks: circular imports, files imported by 15 or more files (or 10% of files), unresolved
imports, data-access folders importing endpoint folders, a database written by more than one
container, known advisories and end-of-life versions (from research).

## Sequences and the data model

- `buildrax design --sequence "POST /api/orders"`: the handler (from the function index), its
  calls followed into repo functions (3 deep), its proven data operations in source order, queue
  hand-offs to the worker that consumes the same queue (async), and the response. Static: one
  path through the code as written, not a recorded run.
- `buildrax design --erd`: data models grouped by database, with fields, relations and the files
  whose data operations read or write each one.
- `--mermaid` prints either as Mermaid text; `--json` as data.

## Design view (viewer, key D)

Five tabs: **Architecture** (C1 context → C2 containers → C3 components → C4 code: double-click a
box, or select it and press Enter, to zoom in; the breadcrumb, "Zoom out" or Backspace zoom out;
the transition grows the next level out of the box you opened and respects the Motion setting and
reduced-motion), **Sequences** (pick an endpoint, Play or step through it; each step links to its
file and line), **Data model** (ER diagram per database), **Concepts** and **Scorecard**. Selecting
a box shows what it is, its provenance, connections, the concepts found in it, the rationale
(Why) and any imported agent review. Ctrl+scroll zooms a drawing, drag pans it. Everything is
computed in the page from the embedded model and side files; it works offline.

## Guided tour (`buildrax tour`, viewer: Design view → Guided tour)

A narrated walk through today's scan, built from templates over the design model (no AI). Stops:
what the system is, who uses it, the building blocks, up to five main parts (what each serves,
reads, writes, publishes and consumes, its folders and the concepts found in it), where the data
lives (who writes and reads each store, shared databases), one request step by step (the endpoint
whose sequence touches the most), the data model, the patterns in use, recorded decisions, risks
and gaps (absent checks are called "not seen by the scan"), the agent review if one was imported
(labelled AI inference), and where to go next. Every sentence carries its provenance.

In the viewer each stop drives the Design view: it switches tab, zooms (with the same animated
transition), highlights the boxes it talks about and dims the rest, or steps the sequence. Back,
Next, Play (timed by the length of the stop), ←/→ and Esc; the current stop is kept in the URL.
`buildrax tour --markdown` writes it as a document; `--json` gives the stops and their views.

## Agent review (AI, through your coding agent)

BuildRAX never calls a model. AI judgement comes from the coding agent you already use:

1. `buildrax design --pack` writes `.buildrax/design-pack.md`: rules, the design summary, the ids
   the agent may cite, recorded decisions and the exact JSON shape to return (a few thousand
   tokens). Notes are never included.
2. The agent reads the code, writes its review as JSON (`buildrax-design-review/v1`: items of type
   flaw, risk, strength, rationale or recommendation, each naming nodes, optional `file:line`
   evidence, optional HTTPS sources with the date read) and runs
   `buildrax design --import review.json`.
3. The CLI checks every item: ids must exist in the model or the design, evidence lines must fall
   inside scanned files, sources must be public HTTPS URLs, concept ids must be in the catalogue,
   and severity is only for flaws and risks. Any problem rejects the whole import with a list to
   fix; nothing is stored.
4. Accepted reviews go to `.buildrax/design-review.json`, separate from the model. `buildrax
design` shows them labelled **AI inference, unverified**, or **AI inference, cited** when the
   item names a source, and warns when the review was checked against an older scan.
