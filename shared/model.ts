/**
 * The wire contract: what the API sends and the client reads. Field names are
 * camelCase here and snake_case in the database; the repositories map between.
 */

export type PatternFormat = 'envelope' | 'pdf' | 'book' | 'other'

/**
 * One vocabulary for what a piece of cloth is **for** — on a fabric and on a
 * pattern's requirement, so "interfacing" means one thing in both places
 * (v2-plan §22).
 *
 * `garment` is the main cloth. A pattern requirement used to spell it `main`;
 * migration 14 renames the stored values to this vocabulary, and the wire
 * accepts no other.
 */
export type ClothRole =
  | 'garment'
  | 'lining'
  | 'interfacing'
  | 'interlining'
  | 'canvas'
  | 'backing'
  | 'muslin'
  | 'other'

export const CLOTH_ROLES: readonly ClothRole[] = [
  'garment',
  'lining',
  'interfacing',
  'interlining',
  'canvas',
  'backing',
  'muslin',
  'other',
]

export type FabricRole = ClothRole
export type RequirementRole = ClothRole

/**
 * What a web page says about a pattern (v2-plan §19). The suggestion is what
 * gets stored — the page's raw HTML is never kept.
 */
export interface UrlPatternSuggestion {
  name: string | null
  brand: string | null
  number: string | null
  year: number | null
  category: string | null
  linkUrl: string
  format: 'envelope' | 'pdf' | 'book' | 'other' | null
  sizeMin: string | null
  sizeMax: string | null
}
export type NotionKind = 'button' | 'zipper' | 'interfacing' | 'elastic' | 'trim' | 'other'
export type ToolCategory = 'cutting' | 'measuring' | 'pressing' | 'machine' | 'marking' | 'needles_pins' | 'other'

/** Everything that can carry tags. */
export type TaggableType = 'fabric' | 'pattern' | 'thread' | 'tool' | 'notion' | 'project'

export interface Tag {
  id: string
  name: string
  usageCount: number
}

/**
 * What a photo is *of*. A **swatch** is a flat patch of colour — a selvedge, a
 * print repeat — not cloth in the world. Not to be confused with `fabric.role`,
 * which is what the cloth is for (v2-plan §18).
 */
export type PhotoRole = 'photo' | 'swatch'

/**
 * A photo on any record. The bytes are served by id; the metadata is what a
 * list carries. `entityType` is the taggable set — the same six kinds of record.
 */
/**
 * Channel multipliers applied when the photo is drawn (v2-plan §21). `1` means
 * no correction; the bytes on the row are always the original.
 */
export interface WhiteBalance {
  red: number
  green: number
  blue: number
}

export interface Photo {
  id: string
  entityType: TaggableType
  entityId: string
  position: number
  role: PhotoRole
  whiteBalance: WhiteBalance
  contentType: string
  widthPx: number | null
  heightPx: number | null
  byteSize: number
  createdAt: string
}

/**
 * One colour key on a fabric: the colours you would actually match against.
 * A hex value is the only form of colour a filter can use (v2-plan §18).
 */
export interface FabricSwatch {
  id: string
  fabricId: string
  position: number
  /** `#rrggbb`, lower case. */
  hex: string
  /** Free text, autofilled from a small vocabulary and then the person's own. */
  name: string | null
  /** The photo it was read from, if it was read rather than typed. */
  sourcePhotoId: string | null
  createdAt: string
}

export interface FabricSwatchInput {
  hex: string
  name: string | null
  sourcePhotoId: string | null
}

/**
 * A physical piece of a fabric: the 3 m bolt, or the 2 m remnant of the same
 * linen. The fabric is the cloth — fibre, colour, print, width, care — and the
 * cut is what has a length, a price and an acquisition date. A cut cannot move
 * to another fabric: it is a piece of the cloth it was cut from.
 */
export interface FabricCut {
  id: string
  fabricId: string
  position: number
  /** Remaining length — post-wash by definition (v2-plan §17). */
  lengthMm: number | null
  /** What was bought, as the receipt says. Not the same as the pre-wash measurement. */
  originalLengthMm: number | null
  /** The cloth as it measured before its first wash. May be corrected from `originalLengthMm`. */
  lengthPreWashMm: number | null
  /** As it measured after that wash — the shrinkage record. */
  lengthPostWashMm: number | null
  /** The day of the first wash. Null means **no wash recorded**, not "never washed". */
  washedOn: string | null
  costMinor: number | null
  currency: string | null
  acquiredOn: string | null
  createdAt: string
  updatedAt: string
}

export interface FabricCutInput {
  lengthMm: number | null
  originalLengthMm: number | null
  lengthPreWashMm: number | null
  lengthPostWashMm: number | null
  washedOn: string | null
  costMinor: number | null
  currency: string | null
  acquiredOn: string | null
}

export interface Fabric {
  id: string
  name: string
  /**
   * What this cloth is for. `garment` is the main cloth; lining, interfacing,
   * interlining, canvas, backing and muslin are cloth that is *not* the main
   * cloth, and belong here rather than in a counted notion.
   */
  role: FabricRole
  fibre: string | null
  weight: string | null
  colour: string | null
  printType: string | null
  widthMm: number | null
  source: string | null
  location: string | null
  care: string | null
  /** Who designed the print — a different question from `source`, the supplier. */
  artist: string | null
  /** Where this came from, so it can be bought again. http(s) only, checked at write. */
  repurchaseUrl: string | null
  notes: string | null
  /** The physical pieces, oldest first. The totals are a SUM over these. */
  cuts: FabricCut[]
  /** Up to eight colour keys — the strip a person matches against. */
  swatches: FabricSwatch[]
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

/** Everything a caller may set. `id`, `cuts`, `photos` and timestamps are the server's. */
export type FabricInput = Omit<Fabric, 'id' | 'cuts' | 'swatches' | 'photos' | 'createdAt' | 'updatedAt'>

export interface FabricFilters {
  fibre?: string
  location?: string
  /** Only fabrics whose remaining length — the sum of their cuts — is at least this many millimetres. */
  minLengthMm?: number
  tag?: string
  /** "Show me my linings" — a first-class filter, not a tag convention. */
  role?: FabricRole
  /** A hex colour: fabrics with a swatch near it, matched in OKLab, not by string. */
  colour?: string
}

export interface PatternRequirement {
  id: string
  patternViewId: string
  role: RequirementRole
  fabricWidthMm: number | null
  lengthMm: number | null
  note: string | null
}

export type PatternRequirementInput = Omit<PatternRequirement, 'id' | 'patternViewId'>

export interface PatternView {
  id: string
  patternId: string
  label: string
  description: string | null
  position: number
  requirements: PatternRequirement[]
}

export interface PatternViewInput {
  label: string
  description: string | null
}

/** The first page of an owned pattern PDF, rendered by the client on upload. */
export interface PatternFileThumbnail {
  contentType: string
  widthPx: number | null
  heightPx: number | null
}

/** One PDF a pattern owns. Metadata only; the bytes are served by id. */
export interface PatternFile {
  id: string
  patternId: string
  filename: string
  contentType: string
  pageCount: number | null
  byteSize: number
  thumbnail: PatternFileThumbnail | null
  createdAt: string
  updatedAt: string
}

export interface Pattern {
  id: string
  name: string
  brand: string | null
  number: string | null
  format: PatternFormat | null
  sizeMin: string | null
  sizeMax: string | null
  difficulty: string | null
  category: string | null
  source: string | null
  year: number | null
  triedAndTrue: boolean
  linkUrl: string | null
  notes: string | null
  views: PatternView[]
  /** The ordered instructions — a title is a section heading, text is the step. */
  steps: PatternStep[]
  /** Zero or more owned PDFs, oldest first. */
  files: PatternFile[]
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

/** One instruction step. A title is an optional section heading; text is the step. */
export interface PatternStep {
  id: string
  patternId: string
  position: number
  title: string | null
  text: string
  createdAt: string
  updatedAt: string
}

export type PatternStepInput = Pick<PatternStep, 'title' | 'text'>

/** Pattern without its views; the caller may set these, the server owns the rest. */
export interface PatternInput {
  name: string
  brand: string | null
  number: string | null
  format: PatternFormat | null
  sizeMin: string | null
  sizeMax: string | null
  difficulty: string | null
  category: string | null
  source: string | null
  year: number | null
  triedAndTrue: boolean
  linkUrl: string | null
  notes: string | null
  tags: string[]
}

export interface PatternFilters {
  brand?: string
  category?: string
  format?: PatternFormat
  triedAndTrue?: boolean
  tag?: string
}

/** A storage location, derived from the free-text `location` on every record. */
export interface LocationSummary {
  name: string
  fabricCount: number
  threadCount: number
  toolCount: number
  notionCount: number
  total: number
}

export interface Notion {
  id: string
  name: string
  kind: NotionKind | null
  colour: string | null
  spec: string | null
  quantity: number | null
  unit: string | null
  location: string | null
  notes: string | null
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

export type NotionInput = Omit<Notion, 'id' | 'photos' | 'createdAt' | 'updatedAt'>

export interface NotionFilters {
  kind?: NotionKind
  location?: string
  tag?: string
}

/** Thread is its own thing: brand/line, colour code, fibre, weight, spools, metres left. */
export interface Thread {
  id: string
  name: string
  brand: string | null
  colour: string | null
  colourCode: string | null
  fibre: string | null
  weight: string | null
  spools: number | null
  lengthM: number | null
  originalLengthM: number | null
  needleSize: string | null
  location: string | null
  source: string | null
  costMinor: number | null
  currency: string | null
  acquiredOn: string | null
  notes: string | null
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

export type ThreadInput = Omit<Thread, 'id' | 'photos' | 'createdAt' | 'updatedAt'>

export interface ThreadFilters {
  colour?: string
  fibre?: string
  location?: string
  tag?: string
}

export interface Tool {
  id: string
  name: string
  category: ToolCategory | null
  brand: string | null
  spec: string | null
  quantity: number | null
  location: string | null
  needsAttention: boolean
  acquiredOn: string | null
  costMinor: number | null
  currency: string | null
  notes: string | null
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

export type ToolInput = Omit<Tool, 'id' | 'photos' | 'createdAt' | 'updatedAt'>

export interface ToolFilters {
  category?: ToolCategory
  location?: string
  needsAttention?: boolean
  tag?: string
}

// ---------- projects and allocation ----------

export type ProjectStatus = 'planned' | 'cutting' | 'sewing' | 'done' | 'abandoned'

/** Statuses during which a project reserves stash it has not consumed yet. */
export const ACTIVE_PROJECT_STATUSES: readonly ProjectStatus[] = ['planned', 'cutting', 'sewing']

export interface FabricAllocation {
  /** The cut the project takes from — the piece the person physically cut. */
  cutId: string
  lengthMmUsed: number | null
}

export interface ThreadAllocation {
  threadId: string
  lengthMUsed: number | null
}

export interface NotionAllocation {
  notionId: string
  quantityUsed: number | null
}

export interface ProjectAllocations {
  fabrics: FabricAllocation[]
  threads: ThreadAllocation[]
  notions: NotionAllocation[]
}

export interface Project {
  id: string
  title: string
  patternViewId: string | null
  status: ProjectStatus
  /** True once the stash has been decremented for this project. */
  consumed: boolean
  startedOn: string | null
  finishedOn: string | null
  notes: string | null
  allocations: ProjectAllocations
  photos: Photo[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

export type ProjectInput = Omit<Project, 'id' | 'allocations' | 'consumed' | 'photos' | 'createdAt' | 'updatedAt'>

export interface ProjectFilters {
  status?: ProjectStatus
  tag?: string
}

export type ConsumableKind = 'fabric' | 'thread' | 'notion'

export interface ShortfallLine {
  kind: ConsumableKind
  targetId: string
  needed: number | null
  /** Remaining in the stash minus what other active projects have reserved. */
  available: number
  /** Positive when the stash cannot cover the claim; 0 when it can. */
  short: number
  /** Fabric narrower than the pattern asks for. A warning, not a shortfall. */
  tooNarrow: boolean
  /**
   * Fabric only: the cut has **no wash recorded**, so its remaining length is a
   * pre-wash figure and may still shrink (v2-plan §17). A warning, not a
   * shortfall — the cloth is there, it is just not promised to stay.
   */
  unwashed: boolean
}

/** One line of a project's shopping list: what to buy, and how much. */
export interface ShoppingListItem {
  kind: ConsumableKind
  targetId: string
  name: string
  /** The record's own second field, so the line identifies the thing: a thread's colour, a notion's spec. */
  detail: string | null
  /** The stored `source` — where it came from. Notions have none. */
  source: string | null
  /** How much to buy, in the claim's own unit: millimetres of fabric, metres of thread, or a count. */
  amount: number
  /** 'mm' | 'm' | the notion's stored unit — or an imperial label when asked for. */
  unit: string | null
}

export interface SearchHit {
  type: 'fabric' | 'pattern' | 'thread' | 'tool' | 'notion' | 'project'
  id: string
  title: string
  snippet: string | null
  /** Fabric remaining length in millimetres; null for every other hit type. */
  lengthMm: number | null
}

export interface AuthStatus {
  /** True once the instance has been claimed (an account exists). */
  claimed: boolean
  signedIn: boolean
  totpEnabled: boolean
  sessionIdleMinutes: number
}

/**
 * What a model read from a pattern (v2-plan §20). Every field is optional: a
 * reply that cannot be read is *no suggestion*, never a half-written record.
 */
export interface AiSuggestion {
  brand: string | null
  number: string | null
  name: string | null
  sizeMin: string | null
  sizeMax: string | null
  category: string | null
  /** The model's own words, kept for the review so a person can judge it. */
  notes: string | null
}

/** The model's suggested instruction steps, reviewed before anything is written. */
export interface AiStepSuggestion {
  steps: PatternStepInput[]
}

export interface Status {
  ok: true
  fabricCount: number
  patternCount: number
  notionCount: number
  threadCount: number
  toolCount: number
  projectCount: number
  /** What the stash is worth — fabric, thread and tools, one total per currency. */
  stashValue: Array<{ currency: string; minor: number }>
}
