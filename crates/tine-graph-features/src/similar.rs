//! Similar-page detection over one graph view: exact copies (L1), near
//! duplicates (L2: block overlap + MinHash shingles), topic neighbours
//! (L3: TF-IDF cosine), and pages with similar document names (L4). Reads
//! only the parsed active corpus; no I/O.
//!
//! The index is derived state for one published `GraphRev`: its cost is O(P)
//! over active page text, and `similar_to` is O(P) over stored profiles. The
//! Tauri layer caches one index per graph slot and revision.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use tine_core::doc::DocBlock;
use tine_core::editor_text::{is_js_whitespace, js_blank, js_trim};
use tine_core::model::PageKind;
use tine_core::refs::page_key;
use tine_store::WholeGraph;

/// Pages shorter than this (normalized characters) take part in no similarity
/// relation: tiny stubs ("TODO", a lone tag) would otherwise become twins.
pub const MIN_CONTENT_CHARS: usize = 8;
/// L2: minimum block-Dice or MinHash-Jaccard estimate for a near duplicate.
pub const NEAR_THRESHOLD: f32 = 0.60;
/// L3: minimum TF-IDF cosine for a topic neighbour.
pub const TOPIC_THRESHOLD: f32 = 0.30;
/// L3 also requires this many shared weighted terms, so one repeated rare word
/// does not link two unrelated pages.
pub const TOPIC_MIN_SHARED_TERMS: usize = 2;
/// L4: minimum fuzzy similarity between normalized document names.
pub const NAME_THRESHOLD: f32 = 0.72;
/// L4: maximum name-similar pages listed under the document name.
pub const MAX_NAME: usize = 8;
pub const MAX_NEAR: usize = 8;
pub const MAX_TOPIC: usize = 5;
pub const MAX_OVERVIEW_CLUSTERS: usize = 50;
pub const MAX_OVERVIEW_TOPICS: usize = 50;
/// Safety ceiling for a caller asking the overview to show more entries.
pub const MAX_OVERVIEW_LIMIT: usize = 1000;
/// A contiguous run of this many identical blocks, with at least this many
/// normalized characters, is a duplicate signal on its own even when the rest
/// of the pages differs ("a series of identical blocks").
pub const MIN_RUN_BLOCKS: usize = 2;
pub const MIN_RUN_CHARS: usize = 16;
/// A contiguous run only promotes a pair to "near" when it covers at least
/// this share of block text on both sides (checked against the shorter and
/// the longer page). Shared boilerplate (a summary checklist, a template
/// footer, or a copied section inside a much larger page) must not mark two
/// mostly unrelated pages as near duplicates.
pub const MIN_RUN_COVERAGE: f32 = 0.20;

/// The block property, also defined in `tine_core::tine_keys`, read here to
/// keep the duplicate-detection contract next to its collector.
const IGNORE_DUPLICATES_PROPERTY: &str = tine_core::tine_keys::IGNORE_DUPLICATES;

const MINHASH_K: usize = 16;
const MAX_SHINGLES: usize = 512;
const MAX_TOKENS: usize = 4096;
const MAX_TERMS: usize = 96;

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x1000_0000_01b3;

/// One similar page as the page-header row shows it: `relation` is `exact`,
/// `near`, `topic` or `name`; `score` is in 0..=1 (rounded to three decimals).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarPageWire {
    pub name: String,
    pub kind: &'static str,
    pub relation: &'static str,
    pub score: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarPagesWire {
    pub name: String,
    pub items: Vec<SimilarPageWire>,
}

/// One page in the whole-graph similar-pages overview.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarPageRefWire {
    pub name: String,
    pub kind: &'static str,
}

/// A connected duplicate group: two or more pages linked by exact/near
/// relations. `relation` is `exact` when every member has the same normalized
/// body, otherwise `near`; `score` is the average pairwise similarity.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarClusterWire {
    pub relation: &'static str,
    pub score: f32,
    pub pages: Vec<SimilarPageRefWire>,
}

/// An unordered pair of pages whose vocabulary is related without being
/// duplicates (L3).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarTopicPairWire {
    pub a: SimilarPageRefWire,
    pub b: SimilarPageRefWire,
    pub score: f32,
}

/// Whole-graph overview for the "similar pages" dialog. Duplicate clusters
/// come first, then topic-only pairs; `more_*` counts the entries dropped by
/// the display caps.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarOverviewWire {
    pub clusters: Vec<SimilarClusterWire>,
    pub more_clusters: usize,
    pub topics: Vec<SimilarTopicPairWire>,
    pub more_topics: usize,
}

/// One page containing a contiguous sequence of blocks identical to pasted
/// content. `score` is the matched run's share of the shorter sequence
/// (0..=1, rounded to three decimals).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SimilarBlockMatchWire {
    pub name: String,
    pub kind: &'static str,
    pub matched_blocks: usize,
    pub matched_chars: usize,
    pub score: f32,
}

/// Derived profiles for the active pages: content profiles for pages with
/// enough content, plus every page's normalized name for name-similar rows.
/// Holds no page documents and no file paths beyond the page id used to skip
/// the query page.
pub struct SimilarIndex {
    pages: Vec<PageProfile>,
    names: Vec<NameProfile>,
    overview_cache: OnceLock<CachedOverview>,
    /// Lazily built block/MinHash/term postings shared by single and batch
    /// lookups; rebuilt only when the index itself is rebuilt.
    content_index: OnceLock<BatchContentIndex>,
    /// Reusable candidate marks / term counters for lookups; sized once with
    /// the index instead of allocating scratch vectors per query.
    lookup_scratch: Mutex<BatchScratch>,
    /// One key per corpus page, in corpus order (parallel to `names`). Used
    /// to persist profiles and to validate incremental reuse across launches.
    cache_keys: Vec<CachedPageKey>,
    /// Runtime page index for each cache key (`None` = excluded blank/short page).
    page_slots: Vec<Option<usize>>,
    cache_reused: usize,
    cache_rebuilt: usize,
    cache_loaded: bool,
}

const SIMILAR_CACHE_VERSION: u32 = 1;

/// On-disk cache of the derived similarity profiles and optional overview.
/// The Tauri layer owns the file location and atomic write; this crate only
/// decodes/encodes it and reuses entries whose page fingerprint is unchanged.
pub struct SimilarIndexCache {
    version: u32,
    ignore_blank: bool,
    entries: Vec<CachedPageEntry>,
    overview: Option<CachedOverviewData>,
}

#[derive(Clone)]
struct CachedPageKey {
    id: String,
    fingerprint: u64,
}

struct CachedPageEntry {
    id: String,
    fingerprint: u64,
    page: Option<CachedPageProfile>,
    name: CachedNameProfile,
}

#[derive(Serialize, Deserialize)]
struct CachedPageEntryWire {
    id: String,
    fingerprint: u64,
    page: Option<CachedPageProfile>,
    name: CachedNameProfile,
}

#[derive(Serialize, Deserialize)]
struct SimilarIndexCacheWire {
    version: u32,
    ignore_blank: bool,
    entries: Vec<CachedPageEntryWire>,
    overview: Option<CachedOverviewData>,
}

#[derive(Serialize, Deserialize, Clone)]
struct CachedNameProfile {
    key: String,
    name: String,
    kind: String,
    core: Vec<char>,
    substantive: bool,
}

#[derive(Serialize, Deserialize)]
struct CachedPageProfile {
    key: String,
    name: String,
    kind: String,
    exact_hash: u64,
    body_chars: u32,
    blocks: Vec<(u64, u32)>,
    block_chars: u32,
    seq: Vec<(u64, u32)>,
    positions: Vec<(u64, Vec<u32>)>,
    total_block_chars: u32,
    max_repeat: u32,
    minhash: Option<Vec<u64>>,
    terms: Vec<(u64, u32)>,
    /// TF-IDF weights parallel to `terms`; empty in caches written before
    /// weights were persisted, in which case vectors are rebuilt on load.
    #[serde(default)]
    weights: Vec<f32>,
}

#[derive(Serialize, Deserialize)]
struct CachedOverviewData {
    clusters: Vec<CachedClusterData>,
    topics: Vec<(f32, usize, usize)>,
}

#[derive(Serialize, Deserialize)]
struct CachedClusterData {
    members: Vec<usize>,
    exact: bool,
    score: f32,
}

/// A page's document-name fingerprint, independent of its content. Kept for
/// blank and very short pages too, so a named page can still show pages whose
/// document name is similar. Conflict-copy suffixes ("（冲突副本 …）") and copy
/// counters (" 2", " copy 2", "（2）") are stripped before comparing.
struct NameProfile {
    key: String,
    name: String,
    kind: &'static str,
    core: Vec<char>,
    /// Sorted adjacent character pairs, ready for allocation-free dice scoring.
    bigrams: Vec<(char, char)>,
    substantive: bool,
}

struct CachedCluster {
    members: Vec<usize>,
    exact: bool,
    score: f32,
}

struct CachedOverview {
    clusters: Vec<CachedCluster>,
    topics: Vec<(f32, usize, usize)>,
}

/// Dense triangular bitset / scalar accumulator indexed by an unordered pair
/// `i < j` of page indices. For the page counts Tine graphs hold this is far
/// smaller and faster than a hash map keyed by pairs.
struct PairBits {
    n: usize,
    words: Vec<u64>,
}

impl PairBits {
    fn new(n: usize) -> Self {
        let pairs = n.saturating_mul(n.saturating_sub(1)) / 2;
        Self {
            n,
            words: vec![0; pairs.div_ceil(64)],
        }
    }

    #[inline]
    fn pair_index(&self, i: usize, j: usize) -> usize {
        debug_assert!(i < j && j < self.n);
        i * self.n - i * (i + 1) / 2 + (j - i - 1)
    }

    /// Returns true when this pair was not set before.
    fn set(&mut self, i: usize, j: usize) -> bool {
        let (i, j) = if i < j { (i, j) } else { (j, i) };
        let index = self.pair_index(i, j);
        let mask = 1u64 << (index & 63);
        let word = &mut self.words[index >> 6];
        if (*word & mask) != 0 {
            return false;
        }
        *word |= mask;
        true
    }

    #[inline]
    fn has(&self, i: usize, j: usize) -> bool {
        if i == j {
            return false;
        }
        let (i, j) = if i < j { (i, j) } else { (j, i) };
        let index = self.pair_index(i, j);
        (self.words[index >> 6] & (1u64 << (index & 63))) != 0
    }
}

struct PageProfile {
    key: String,
    name: String,
    kind: &'static str,
    exact_hash: u64,
    body_chars: u32,
    blocks: HashMap<u64, u32>,
    block_chars: u32,
    /// Ordered normalized blocks (hash, normalized char length).
    seq: Vec<(u64, u32)>,
    /// Positions of each block hash in `seq`, for contiguous-run checks.
    positions: HashMap<u64, Vec<u32>>,
    /// Sum of every block's normalized length, including repeated blocks.
    total_block_chars: u32,
    /// Most occurrences of any single block hash in `seq`.
    max_repeat: u32,
    minhash: Option<Box<[u64; MINHASH_K]>>,
    terms: Vec<(u64, u32)>,
    vector: Vec<(u64, f32)>,
}

/// Decode a persisted similarity cache. Returns `None` for corrupt, oversized,
/// outdated or structurally invalid cache files so callers fall back to a
/// fresh build instead of failing the command.
pub fn decode_similar_index_cache(bytes: &[u8]) -> Option<SimilarIndexCache> {
    const MAX_CACHE_BYTES: usize = 128 * 1024 * 1024;
    if bytes.is_empty() || bytes.len() > MAX_CACHE_BYTES {
        return None;
    }
    let wire: SimilarIndexCacheWire = serde_json::from_slice(bytes).ok()?;
    if wire.version != SIMILAR_CACHE_VERSION || wire.entries.len() > 1_000_000 {
        return None;
    }
    let mut entries = Vec::with_capacity(wire.entries.len());
    for entry in wire.entries {
        if entry.id.is_empty()
            || kind_from_cache(&entry.name.kind).is_none()
            || !entry.name.core.iter().all(|ch| !ch.is_control())
        {
            return None;
        }
        if let Some(page) = &entry.page {
            if kind_from_cache(&page.kind).is_none()
                || page
                    .minhash
                    .as_ref()
                    .is_some_and(|signature| signature.len() != MINHASH_K)
                || page.blocks.len() > 1_000_000
                || page.seq.len() > 1_000_000
                || page.terms.len() > MAX_TERMS
                || page.weights.len() > page.terms.len()
                || (!page.weights.is_empty() && page.weights.len() != page.terms.len())
                || page.weights.iter().any(|weight| !weight.is_finite())
            {
                return None;
            }
        }
        entries.push(CachedPageEntry {
            id: entry.id,
            fingerprint: entry.fingerprint,
            page: entry.page,
            name: entry.name,
        });
    }
    Some(SimilarIndexCache {
        version: wire.version,
        ignore_blank: wire.ignore_blank,
        entries,
        overview: wire.overview,
    })
}

impl SimilarIndex {
    /// Build the index from the view's active parsed pages, ignoring blank
    /// pages (the default).
    pub fn build(view: &WholeGraph) -> Self {
        Self::build_with_options(view, true)
    }

    /// Build the index from the view's active parsed pages. When
    /// `ignore_blank` is false, pages with no non-ignored text enter the
    /// index as empty profiles and match each other as exact duplicates.
    pub fn build_with_options(view: &WholeGraph, ignore_blank: bool) -> Self {
        Self::build_with_cache(view, ignore_blank, None)
    }

    /// Build the index, reusing unchanged page profiles (and the computed
    /// overview when every page is unchanged in the same order) from a cache
    /// decoded from the previous launch. Only edited/new pages are tokenized
    /// and hashed again; TF-IDF vectors are always recomputed from the corpus
    /// so document frequencies stay exact.
    pub fn build_with_cache(
        view: &WholeGraph,
        ignore_blank: bool,
        previous: Option<SimilarIndexCache>,
    ) -> Self {
        let corpus = view.corpus(None, true);
        let previous = previous.filter(|cache| {
            cache.version == SIMILAR_CACHE_VERSION && cache.ignore_blank == ignore_blank
        });
        let order_matches = previous.as_ref().is_some_and(|cache| {
            cache.entries.len() == corpus.pages.len()
                && cache
                    .entries
                    .iter()
                    .zip(&corpus.pages)
                    .all(|(entry, page)| entry.id.as_str() == page.id.as_ref())
        });
        let (mut old_entries, previous_overview) = match previous {
            Some(SimilarIndexCache {
                entries, overview, ..
            }) => {
                let map = entries
                    .into_iter()
                    .map(|mut entry| (std::mem::take(&mut entry.id), entry))
                    .collect::<HashMap<_, _>>();
                (Some(map), overview)
            }
            None => (None, None),
        };

        let mut names = Vec::with_capacity(corpus.pages.len());
        let mut pages: Vec<PageProfile> = Vec::with_capacity(corpus.pages.len());
        let mut cache_keys = Vec::with_capacity(corpus.pages.len());
        let mut page_slots = Vec::with_capacity(corpus.pages.len());
        let mut cache_reused = 0usize;
        let mut all_reused = order_matches;
        for page in &corpus.pages {
            let id = page.id.to_string();
            let fingerprint = page_fingerprint(page);
            let reused = old_entries
                .as_mut()
                .and_then(|entries| entries.remove(&id))
                .filter(|entry| entry.fingerprint == fingerprint);
            if let Some(entry) = reused {
                cache_reused += 1;
                names.push(entry.name.into_profile());
                let page_slot = entry.page.map(|cached| {
                    pages.push(cached.into_profile());
                    pages.len() - 1
                });
                page_slots.push(page_slot);
            } else {
                all_reused = false;
                names.push(NameProfile::build(page));
                let page_slot = PageProfile::build(page, ignore_blank).map(|profile| {
                    pages.push(profile);
                    pages.len() - 1
                });
                page_slots.push(page_slot);
            }
            cache_keys.push(CachedPageKey { id, fingerprint });
        }
        // When every page came from the same unchanged corpus, persisted
        // TF-IDF weights are still exact (document frequencies cannot move)
        // and the whole vector rebuild can be skipped.
        let vectors_reused = all_reused
            && pages
                .iter()
                .all(|page| page.vector.len() == page.terms.len());
        if !vectors_reused {
            let page_count = pages.len() as f32;
            let mut document_frequency: HashMap<u64, u32> = HashMap::new();
            for page in &pages {
                for &(term, _) in &page.terms {
                    *document_frequency.entry(term).or_insert(0) += 1;
                }
            }
            for page in &mut pages {
                let mut vector: Vec<(u64, f32)> = page
                    .terms
                    .iter()
                    .map(|&(term, tf)| {
                        let df = document_frequency.get(&term).copied().unwrap_or(0) as f32;
                        let idf = ((page_count + 1.0) / (df + 1.0)).ln() + 1.0;
                        (term, (1.0 + (tf as f32).ln()) * idf)
                    })
                    .collect();
                let norm = vector.iter().map(|(_, weight)| weight * weight).sum::<f32>().sqrt();
                if norm > 0.0 {
                    for (_, weight) in &mut vector {
                        *weight /= norm;
                    }
                }
                page.vector = vector;
            }
        }
        let overview_cache = OnceLock::new();
        if all_reused {
            if let Some(overview) = previous_overview {
                let cached = overview.into_runtime(pages.len());
                if let Some(cached) = cached {
                    let _ = overview_cache.set(cached);
                }
            }
        }
        let lookup_scratch = Mutex::new(BatchScratch::new(pages.len(), names.len()));
        Self {
            pages,
            names,
            overview_cache,
            content_index: OnceLock::new(),
            lookup_scratch,
            cache_keys,
            page_slots,
            cache_reused,
            cache_rebuilt: corpus.pages.len().saturating_sub(cache_reused),
            cache_loaded: all_reused,
        }
    }

    /// True when every corpus page profile came from the supplied cache.
    pub fn cache_loaded(&self) -> bool {
        self.cache_loaded
    }

    /// Number of page profiles reused from the supplied cache.
    pub fn cache_reused_pages(&self) -> usize {
        self.cache_reused
    }

    /// Number of page profiles rebuilt from parsed page content.
    pub fn cache_rebuilt_pages(&self) -> usize {
        self.cache_rebuilt
    }

    /// True once the overview has been loaded from cache or computed.
    pub fn overview_cached(&self) -> bool {
        self.overview_cache.get().is_some()
    }

    /// Consume the index into a cache snapshot usable by
    /// [`SimilarIndex::build_with_cache`]. Lets the desktop host update the
    /// index after a publication change without re-reading or JSON-decoding
    /// the previous on-disk cache.
    pub fn into_cache(self, ignore_blank: bool) -> SimilarIndexCache {
        let SimilarIndex {
            pages,
            names,
            overview_cache,
            cache_keys,
            page_slots,
            ..
        } = self;
        let mut slots: Vec<Option<PageProfile>> = pages.into_iter().map(Some).collect();
        let mut entries = Vec::with_capacity(cache_keys.len());
        for ((key, name), slot) in cache_keys.into_iter().zip(names).zip(page_slots) {
            let page = slot
                .and_then(|index| slots[index].take())
                .map(PageProfile::into_cached);
            entries.push(CachedPageEntry {
                id: key.id,
                fingerprint: key.fingerprint,
                page,
                name: name.into_cached(),
            });
        }
        SimilarIndexCache {
            version: SIMILAR_CACHE_VERSION,
            ignore_blank,
            entries,
            overview: overview_cache.into_inner().map(CachedOverview::into_data),
        }
    }

    /// Encode profiles and the current overview (when computed) as JSON bytes.
    pub fn encode_cache(&self, ignore_blank: bool) -> Result<Vec<u8>, String> {
        let mut entries = Vec::with_capacity(self.cache_keys.len());
        for (index, key) in self.cache_keys.iter().enumerate() {
            let name = self.names[index].to_cached();
            let page = self.page_slots[index].map(|slot| self.pages[slot].to_cached());
            entries.push(CachedPageEntryWire {
                id: key.id.clone(),
                fingerprint: key.fingerprint,
                page,
                name,
            });
        }
        let overview = self.overview_cache.get().map(CachedOverview::to_data);
        let wire = SimilarIndexCacheWire {
            version: SIMILAR_CACHE_VERSION,
            ignore_blank,
            entries,
            overview,
        };
        serde_json::to_vec(&wire).map_err(|error| error.to_string())
    }

    /// Resolve a batch of page names against one index. Content candidates come
    /// from shared block / MinHash band / shared term postings built once, so a
    /// large import does not scan every page's blocks and vector per imported
    /// page.
    pub fn similar_to_batch(&self, names: &[String], max_near: usize, max_topic: usize) -> Vec<SimilarPagesWire> {
        if names.len() <= 1 {
            return names
                .iter()
                .map(|name| SimilarPagesWire {
                    name: name.clone(),
                    items: self.similar_to(name, max_near, max_topic),
                })
                .collect();
        }
        let prepared = self.content_index.get_or_init(|| BatchContentIndex::build(&self.pages, &self.names));
        let mut scratch_guard = self.lookup_scratch.lock().unwrap();
        let scratch = &mut *scratch_guard;
        names
            .iter()
            .map(|name| {
                let key = page_key(name);
                let page_indices = prepared.page_indices(&key);
                let name_indices = prepared.name_indices(&key);
                let targets: Vec<&PageProfile> = page_indices
                    .iter()
                    .map(|&index| &self.pages[index as usize])
                    .collect();
                let name_targets: Vec<&NameProfile> = name_indices
                    .iter()
                    .map(|&index| &self.names[index as usize])
                    .collect();
                let items = if targets.is_empty() && name_targets.is_empty() {
                    Vec::new()
                } else {
                    let mut candidates = std::mem::take(&mut scratch.candidates);
                    prepared.content_candidates(&self.pages, &key, &targets, scratch, &mut candidates);
                    candidates.sort_unstable();
                    let has_name = name_targets.iter().any(|page| page.substantive);
                    let mut name_buffer = std::mem::take(&mut scratch.name_candidates);
                    if has_name {
                        prepared.name_candidates(name_targets[0], scratch, &mut name_buffer);
                    }
                    let items = self.similar_to_resolved(
                        &key,
                        &targets,
                        &name_targets,
                        Some(&candidates),
                        has_name.then_some(name_buffer.as_slice()),
                        max_near,
                        max_topic,
                    );
                    scratch.candidates = candidates;
                    scratch.name_candidates = name_buffer;
                    items
                };
                SimilarPagesWire {
                    name: name.clone(),
                    items,
                }
            })
            .collect()
    }

    /// Similar pages of `name`: exact/near first (score desc), then topic
    /// neighbours (score desc), then other pages whose document name is
    /// similar (score desc). Excludes the queried page's own identity and
    /// pages already listed under a content relation.
    pub fn similar_to(&self, name: &str, max_near: usize, max_topic: usize) -> Vec<SimilarPageWire> {
        let key = page_key(name);
        let prepared = self.content_index.get_or_init(|| BatchContentIndex::build(&self.pages, &self.names));
        let targets: Vec<&PageProfile> = prepared
            .page_indices(&key)
            .iter()
            .map(|&index| &self.pages[index as usize])
            .collect();
        let name_targets: Vec<&NameProfile> = prepared
            .name_indices(&key)
            .iter()
            .map(|&index| &self.names[index as usize])
            .collect();
        if targets.is_empty() && name_targets.is_empty() {
            return Vec::new();
        }
        let mut scratch_guard = self.lookup_scratch.lock().unwrap();
        let scratch = &mut *scratch_guard;
        let mut candidates = std::mem::take(&mut scratch.candidates);
        prepared.content_candidates(&self.pages, &key, &targets, scratch, &mut candidates);
        candidates.sort_unstable();
        let has_name = name_targets.iter().any(|page| page.substantive);
        let mut name_buffer = std::mem::take(&mut scratch.name_candidates);
        if has_name {
            prepared.name_candidates(name_targets[0], scratch, &mut name_buffer);
        }
        let items = self.similar_to_resolved(
            &key,
            &targets,
            &name_targets,
            Some(&candidates),
            has_name.then_some(name_buffer.as_slice()),
            max_near,
            max_topic,
        );
        scratch.candidates = candidates;
        scratch.name_candidates = name_buffer;
        items
    }

    fn similar_to_resolved(
        &self,
        key: &str,
        targets: &[&PageProfile],
        name_targets: &[&NameProfile],
        candidates: Option<&[usize]>,
        name_candidates: Option<&[usize]>,
        max_near: usize,
        max_topic: usize,
    ) -> Vec<SimilarPageWire> {
        let mut near: Vec<(u8, f32, &PageProfile)> = Vec::new();
        let mut topic: Vec<(f32, &PageProfile)> = Vec::new();
        match candidates {
            Some(indices) => {
                for &index in indices {
                    consider_similar_candidate(&self.pages[index], key, targets, &mut near, &mut topic);
                }
            }
            None => {
                for candidate in &self.pages {
                    consider_similar_candidate(candidate, key, targets, &mut near, &mut topic);
                }
            }
        }

        keep_top_sorted(&mut near, max_near, |a, b| {
            a.0.cmp(&b.0)
                .then(b.1.total_cmp(&a.1))
                .then_with(|| a.2.name.cmp(&b.2.name))
                .then_with(|| a.2.kind.cmp(b.2.kind))
        });
        keep_top_sorted(&mut topic, max_topic, |a, b| {
            b.0.total_cmp(&a.0)
                .then_with(|| a.1.name.cmp(&b.1.name))
                .then_with(|| a.1.kind.cmp(b.1.kind))
        });

        let mut out = Vec::new();
        let mut seen: HashSet<(&str, &str)> = HashSet::new();
        for &(rank, score, page) in near.iter().take(max_near) {
            if seen.insert((&page.name, page.kind)) {
                out.push(similar_wire(page, if rank == 0 { "exact" } else { "near" }, score));
            }
        }
        for &(score, page) in topic.iter() {
            if out.len() >= max_near + max_topic {
                break;
            }
            if seen.insert((&page.name, page.kind)) {
                out.push(similar_wire(page, "topic", score));
            }
        }

        let name_target = name_targets[0];
        if name_targets.iter().any(|page| page.substantive) {
            let mut name_matches = match name_candidates {
                Some(indices) => collect_name_matches(
                    indices.iter().map(|&index| &self.names[index]),
                    key,
                    name_target,
                    &seen,
                ),
                None => collect_name_matches(self.names.iter(), key, name_target, &seen),
            };
            keep_top_sorted(&mut name_matches, MAX_NAME, |a, b| {
                b.0.total_cmp(&a.0)
                    .then_with(|| a.1.name.cmp(&b.1.name))
                    .then_with(|| a.1.kind.cmp(&b.1.kind))
            });
            for (score, page) in name_matches.into_iter() {
                if seen.insert((&page.name, page.kind)) {
                    out.push(SimilarPageWire {
                        name: page.name.clone(),
                        kind: page.kind,
                        relation: "name",
                        score: (score * 1000.0).round() / 1000.0,
                    });
                }
            }
        }
        out
    }

    /// Whole-graph duplicate clusters (exact/near connected components) and
    /// topic-only pairs, capped for display. The expensive scan is computed
    /// once per index and cached; later cap changes ("Show more") only slice
    /// the cached lists. Near candidates come from block postings and MinHash
    /// matches, topic pairs from an inverted term index, so unrelated page
    /// pairs never pay for block intersection or contiguous-run searches.
    pub fn overview(&self, max_clusters: usize, max_topics: usize) -> SimilarOverviewWire {
        let cached = self.overview_cache.get_or_init(|| self.compute_overview());
        let total_clusters = cached.clusters.len();
        let clusters = cached
            .clusters
            .iter()
            .take(max_clusters)
            .map(|cluster| SimilarClusterWire {
                relation: if cluster.exact { "exact" } else { "near" },
                score: cluster.score,
                pages: cluster
                    .members
                    .iter()
                    .map(|&i| page_ref(&self.pages[i]))
                    .collect(),
            })
            .collect();
        let total_topics = cached.topics.len();
        let topics = cached
            .topics
            .iter()
            .take(max_topics)
            .map(|&(score, i, j)| SimilarTopicPairWire {
                a: page_ref(&self.pages[i]),
                b: page_ref(&self.pages[j]),
                score: round3(score),
            })
            .collect();
        SimilarOverviewWire {
            clusters,
            more_clusters: total_clusters.saturating_sub(max_clusters),
            topics,
            more_topics: total_topics.saturating_sub(max_topics),
        }
    }

    fn compute_overview(&self) -> CachedOverview {
        let count = self.pages.len();
        let mut parent: Vec<usize> = (0..count).collect();
        let mut near_pairs = PairBits::new(count);
        let prepared = self.content_index.get_or_init(|| BatchContentIndex::build(&self.pages, &self.names));

        // Exact copies: one linear grouping instead of checking every pair.
        for members in prepared.exact_groups.values() {
            if members.len() < 2 {
                continue;
            }
            for x in 0..members.len() {
                let i = members[x] as usize;
                for y in (x + 1)..members.len() {
                    let j = members[y] as usize;
                    if self.pages[i].key == self.pages[j].key {
                        continue;
                    }
                    union(&mut parent, i, j);
                    near_pairs.set(i, j);
                }
            }
        }

        // Near candidates: any pair that shares a block hash, or whose MinHash
        // signatures already reach the near threshold. This is complete for
        // `near_score`: block Dice and contiguous runs need a shared block,
        // and a MinHash match alone clears the threshold.
        let mut candidate_bits = PairBits::new(count);
        let mut candidates: Vec<(u32, u32)> = Vec::new();
        for postings in prepared.block_postings.values() {
            if postings.len() < 2 {
                continue;
            }
            for x in 0..postings.len() {
                let i = postings[x] as usize;
                for y in (x + 1)..postings.len() {
                    let j = postings[y] as usize;
                    if self.pages[i].key == self.pages[j].key {
                        continue;
                    }
                    if candidate_bits.set(i, j) {
                        candidates.push((i as u32, j as u32));
                    }
                }
            }
        }
        // MinHash candidates: two signatures can only reach the near threshold
        // when they agree on at least `min_equal` of the K positions. Partition
        // the positions into K - min_equal + 1 disjoint bands: by pigeonhole,
        // any such pair shares an identical band, so grouping pages per band
        // finds every candidate without an all-pairs O(pages^2 * K) scan.
        for bucket in &prepared.band_buckets {
            for postings in bucket.values() {
                if postings.len() < 2 {
                    continue;
                }
                for x in 0..postings.len() {
                    let i = postings[x] as usize;
                    let a = &self.pages[i];
                    let Some(signature_a) = &a.minhash else {
                        continue;
                    };
                    for y in (x + 1)..postings.len() {
                        let j = postings[y] as usize;
                        let b = &self.pages[j];
                        let Some(signature_b) = &b.minhash else {
                            continue;
                        };
                        if a.key == b.key {
                            continue;
                        }
                        if a.exact_hash == b.exact_hash && a.body_chars == b.body_chars {
                            continue;
                        }
                        if !candidate_bits.set(i, j) {
                            continue;
                        }
                        let equal = signature_a
                            .iter()
                            .zip(signature_b.iter())
                            .filter(|(left, right)| left == right)
                            .count();
                        if (equal as f32 / MINHASH_K as f32) >= NEAR_THRESHOLD {
                            candidates.push((i as u32, j as u32));
                        }
                    }
                }
            }
        }

        for &(left, right) in &candidates {
            let i = left as usize;
            let j = right as usize;
            let a = &self.pages[i];
            let b = &self.pages[j];
            if a.exact_hash == b.exact_hash && a.body_chars == b.body_chars {
                continue;
            }
            if near_score(a, b) >= NEAR_THRESHOLD {
                union(&mut parent, i, j);
                near_pairs.set(i, j);
            }
        }
        drop(candidate_bits);
        drop(candidates);

        // Topic pairs: exact sparse cosine via an inverted term index. Terms
        // are visited in ascending order so the accumulated dot product keeps
        // the same summation order as `cosine`.
        let term_postings = &prepared.term_postings;
        let mut term_keys: Vec<u64> = term_postings.keys().copied().collect();
        term_keys.sort_unstable();
        let mut topics: Vec<(f32, usize, usize)> = Vec::new();
        let pair_count = count.saturating_mul(count.saturating_sub(1)) / 2;
        if pair_count <= 20_000_000 {
            let mut dots = vec![0.0f32; pair_count];
            let mut seen_pairs = PairBits::new(count);
            let mut repeated_pairs = PairBits::new(count);
            let mut touched: Vec<(u32, u32)> = Vec::new();
            for key in &term_keys {
                let postings = &term_postings[key];
                if postings.len() < 2 {
                    continue;
                }
                for x in 0..postings.len() {
                    let (iu, wi) = postings[x];
                    let i = iu as usize;
                    let base = i * count - i * (i + 1) / 2;
                    for y in (x + 1)..postings.len() {
                        let (ju, wj) = postings[y];
                        let j = ju as usize;
                        let index = base + (j - i - 1);
                        if seen_pairs.set(i, j) {
                            touched.push((iu, ju));
                        } else {
                            repeated_pairs.set(i, j);
                        }
                        dots[index] += wi * wj;
                    }
                }
            }
            for &(iu, ju) in &touched {
                let i = iu as usize;
                let j = ju as usize;
                let index = i * count - i * (i + 1) / 2 + (j - i - 1);
                if repeated_pairs.has(i, j)
                    && dots[index] >= TOPIC_THRESHOLD
                    && self.pages[i].key != self.pages[j].key
                    && !near_pairs.has(i, j)
                {
                    topics.push((dots[index], i, j));
                }
            }
        } else {
            let mut accum: HashMap<u64, (f32, u16)> = HashMap::new();
            for key in &term_keys {
                let postings = &term_postings[key];
                if postings.len() < 2 {
                    continue;
                }
                for x in 0..postings.len() {
                    let (iu, wi) = postings[x];
                    let i = iu as u64;
                    for y in (x + 1)..postings.len() {
                        let (ju, wj) = postings[y];
                        let pair_key = (i << 32) | ju as u64;
                        let entry = accum.entry(pair_key).or_insert((0.0, 0));
                        entry.0 += wi * wj;
                        entry.1 += 1;
                    }
                }
            }
            for (pair_key, (dot, shared_terms)) in accum {
                let i = (pair_key >> 32) as usize;
                let j = (pair_key & 0xffff_ffff) as usize;
                if shared_terms >= TOPIC_MIN_SHARED_TERMS as u16
                    && dot >= TOPIC_THRESHOLD
                    && self.pages[i].key != self.pages[j].key
                    && !near_pairs.has(i, j)
                {
                    topics.push((dot, i, j));
                }
            }
        }
        drop(term_keys);
        drop(near_pairs);

        let mut groups: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in 0..count {
            let root = find(&mut parent, i);
            groups.entry(root).or_default().push(i);
        }
        let mut clusters: Vec<CachedCluster> = Vec::new();
        for mut members in groups.into_values() {
            if members.len() < 2 {
                continue;
            }
            members.sort_by(|&a, &b| {
                let pa = &self.pages[a];
                let pb = &self.pages[b];
                pa.name
                    .cmp(&pb.name)
                    .then_with(|| pa.kind.cmp(pb.kind))
                    .then_with(|| pa.key.cmp(&pb.key))
            });
            let first = &self.pages[members[0]];
            let exact = members.iter().all(|&i| {
                let page = &self.pages[i];
                page.exact_hash == first.exact_hash && page.body_chars == first.body_chars
            });
            let score = if exact {
                1.0
            } else {
                let mut sum = 0.0f32;
                let mut pairs = 0usize;
                for x in 0..members.len() {
                    for y in (x + 1)..members.len() {
                        let a = &self.pages[members[x]];
                        let b = &self.pages[members[y]];
                        if a.key == b.key {
                            continue;
                        }
                        let pair_score =
                            if a.exact_hash == b.exact_hash && a.body_chars == b.body_chars {
                                1.0
                            } else {
                                near_score(a, b)
                            };
                        sum += pair_score;
                        pairs += 1;
                    }
                }
                if pairs > 0 {
                    sum / pairs as f32
                } else {
                    1.0
                }
            };
            clusters.push(CachedCluster {
                members,
                exact,
                score: round3(score),
            });
        }
        clusters.sort_by(|a, b| {
            b.members
                .len()
                .cmp(&a.members.len())
                .then_with(|| b.exact.cmp(&a.exact))
                .then_with(|| {
                    self.pages[a.members[0]]
                        .name
                        .cmp(&self.pages[b.members[0]].name)
                })
                .then_with(|| {
                    self.pages[a.members[0]]
                        .kind
                        .cmp(self.pages[b.members[0]].kind)
                })
        });

        topics.sort_by(|a, b| {
            b.0.total_cmp(&a.0)
                .then_with(|| self.pages[a.1].name.cmp(&self.pages[b.1].name))
                .then_with(|| self.pages[a.1].kind.cmp(self.pages[b.1].kind))
                .then_with(|| self.pages[a.2].name.cmp(&self.pages[b.2].name))
                .then_with(|| self.pages[a.2].kind.cmp(self.pages[b.2].kind))
        });
        CachedOverview { clusters, topics }
    }
}

fn find(parent: &mut [usize], x: usize) -> usize {
    let mut root = x;
    while parent[root] != root {
        root = parent[root];
    }
    let mut current = x;
    while parent[current] != current {
        let next = parent[current];
        parent[current] = root;
        current = next;
    }
    root
}

fn union(parent: &mut [usize], a: usize, b: usize) {
    let ra = find(parent, a);
    let rb = find(parent, b);
    if ra != rb {
        parent[rb] = ra;
    }
}

/// Keep only the first `limit` items under `compare` and sort those winners.
/// For large candidate lists this selects the top slice in linear time instead
/// of sorting every candidate only to discard most of them.
fn keep_top_sorted<T>(items: &mut Vec<T>, limit: usize, mut compare: impl FnMut(&T, &T) -> std::cmp::Ordering) {
    if limit == 0 {
        items.clear();
        return;
    }
    if items.len() > limit {
        items.select_nth_unstable_by(limit, &mut compare);
        items.truncate(limit);
    }
    items.sort_by(compare);
}

fn page_ref(page: &PageProfile) -> SimilarPageRefWire {
    SimilarPageRefWire {
        name: page.name.clone(),
        kind: page.kind,
    }
}

fn round3(score: f32) -> f32 {
    (score * 1000.0).round() / 1000.0
}

/// Wire form of `overview` with the default display caps.
pub fn similar_overview_wire(index: &SimilarIndex) -> SimilarOverviewWire {
    similar_overview_wire_with_caps(index, None, None)
}

/// Wire form of `overview` with optional caller-chosen caps ("Show more"),
/// bounded by `MAX_OVERVIEW_LIMIT` so a malformed request cannot ask for an
/// unbounded payload.
pub fn similar_overview_wire_with_caps(
    index: &SimilarIndex,
    max_clusters: Option<usize>,
    max_topics: Option<usize>,
) -> SimilarOverviewWire {
    let max_clusters = max_clusters
        .unwrap_or(MAX_OVERVIEW_CLUSTERS)
        .clamp(1, MAX_OVERVIEW_LIMIT);
    let max_topics = max_topics
        .unwrap_or(MAX_OVERVIEW_TOPICS)
        .clamp(1, MAX_OVERVIEW_LIMIT);
    index.overview(max_clusters, max_topics)
}

fn similar_wire(page: &PageProfile, relation: &'static str, score: f32) -> SimilarPageWire {
    SimilarPageWire {
        name: page.name.clone(),
        kind: page.kind,
        relation,
        score: (score * 1000.0).round() / 1000.0,
    }
}

/// Wire form of `similar_to` with the default limits.
pub fn similar_pages_wire(index: &SimilarIndex, name: &str) -> SimilarPagesWire {
    SimilarPagesWire {
        name: name.to_owned(),
        items: index.similar_to(name, MAX_NEAR, MAX_TOPIC),
    }
}

/// Batch form for import duplicate checks: resolves many page names against
/// one cached index so a large import does not rebuild/lock it per page.
pub fn similar_pages_batch_wire(index: &SimilarIndex, names: &[String]) -> Vec<SimilarPagesWire> {
    index.similar_to_batch(names, MAX_NEAR, MAX_TOPIC)
}

fn consider_similar_candidate<'a>(
    candidate: &'a PageProfile,
    key: &str,
    targets: &[&PageProfile],
    near: &mut Vec<(u8, f32, &'a PageProfile)>,
    topic: &mut Vec<(f32, &'a PageProfile)>,
) {
    if candidate.key == key {
        return;
    }
    let mut best: Option<(u8, f32)> = None;
    for target in targets {
        let found = if candidate.exact_hash == target.exact_hash
            && candidate.body_chars == target.body_chars
        {
            Some((0u8, 1.0f32))
        } else {
            let near_score = near_score(target, candidate);
            if near_score >= NEAR_THRESHOLD {
                Some((1u8, near_score))
            } else {
                let (cosine, shared_terms) = cosine(&target.vector, &candidate.vector);
                (shared_terms >= TOPIC_MIN_SHARED_TERMS && cosine >= TOPIC_THRESHOLD)
                    .then_some((2u8, cosine))
            }
        };
        let Some(found) = found else { continue };
        best = match best {
            Some(current)
                if current.0 < found.0 || (current.0 == found.0 && current.1 >= found.1) =>
            {
                Some(current)
            }
            _ => Some(found),
        };
    }
    if let Some((rank, score)) = best {
        if rank <= 1 {
            near.push((rank, score, candidate));
        } else {
            topic.push((score, candidate));
        }
    }
}

fn collect_name_matches<'a>(
    names: impl Iterator<Item = &'a NameProfile>,
    key: &str,
    target: &NameProfile,
    seen: &HashSet<(&str, &str)>,
) -> Vec<(f32, &'a NameProfile)> {
    let mut matches = Vec::new();
    for candidate in names {
        if candidate.key == key
            || !candidate.substantive
            || seen.contains(&(candidate.name.as_str(), candidate.kind))
        {
            continue;
        }
        if target.core.is_empty() || candidate.core.is_empty() {
            continue;
        }
        let (shorter_len, longer_len) = if target.core.len() <= candidate.core.len() {
            (target.core.len(), candidate.core.len())
        } else {
            (candidate.core.len(), target.core.len())
        };
        if (shorter_len as f32 / longer_len as f32) < 0.5 {
            continue;
        }
        if let Some(score) = name_similarity(target, candidate) {
            matches.push((score, candidate));
        }
    }
    matches
}

struct BatchContentIndex {
    block_postings: HashMap<u64, Vec<u32>>,
    exact_groups: HashMap<(u64, u32), Vec<u32>>,
    band_buckets: Vec<HashMap<u64, Vec<u32>>>,
    band_ranges: Vec<(usize, usize)>,
    term_postings: HashMap<u64, Vec<(u32, f32)>>,
    name_bigrams: HashMap<(char, char), Vec<u32>>,
    page_by_key: HashMap<String, Vec<u32>>,
    name_by_key: HashMap<String, Vec<u32>>,
}

impl BatchContentIndex {
    fn build(pages: &[PageProfile], names: &[NameProfile]) -> Self {
        let min_equal = (NEAR_THRESHOLD * MINHASH_K as f32).ceil() as usize;
        let band_count = MINHASH_K.saturating_sub(min_equal) + 1;
        let mut block_postings: HashMap<u64, Vec<u32>> =
            HashMap::with_capacity(pages.iter().map(|page| page.blocks.len()).sum());
        let mut exact_groups: HashMap<(u64, u32), Vec<u32>> = HashMap::with_capacity(pages.len());
        let band_ranges: Vec<(usize, usize)> = (0..band_count)
            .map(|band| (band * MINHASH_K / band_count, (band + 1) * MINHASH_K / band_count))
            .collect();
        let mut band_buckets: Vec<HashMap<u64, Vec<u32>>> = (0..band_count)
            .map(|_| HashMap::with_capacity(pages.len()))
            .collect();
        let mut term_postings: HashMap<u64, Vec<(u32, f32)>> =
            HashMap::with_capacity(pages.iter().map(|page| page.vector.len()).sum());
        let mut page_by_key: HashMap<String, Vec<u32>> = HashMap::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let index = index as u32;
            exact_groups
                .entry((page.exact_hash, page.body_chars))
                .or_default()
                .push(index);
            page_by_key
                .entry(page.key.clone())
                .or_default()
                .push(index);
            for &block in page.blocks.keys() {
                block_postings.entry(block).or_default().push(index);
            }
            if let Some(signature) = &page.minhash {
                for (bucket, &(start, end)) in band_buckets.iter_mut().zip(&band_ranges) {
                    bucket
                        .entry(minhash_band_key(signature, start, end))
                        .or_default()
                        .push(index);
                }
            }
            for &(term, weight) in &page.vector {
                term_postings.entry(term).or_default().push((index, weight));
            }
        }
        let mut name_bigrams: HashMap<(char, char), Vec<u32>> =
            HashMap::with_capacity(names.iter().map(|name| name.bigrams.len()).sum());
        let mut name_by_key: HashMap<String, Vec<u32>> = HashMap::with_capacity(names.len());
        for (index, name) in names.iter().enumerate() {
            let index = index as u32;
            name_by_key
                .entry(name.key.clone())
                .or_default()
                .push(index);
            let mut previous = None;
            for &bigram in &name.bigrams {
                if previous == Some(bigram) {
                    continue;
                }
                previous = Some(bigram);
                name_bigrams.entry(bigram).or_default().push(index);
            }
        }
        Self {
            block_postings,
            exact_groups,
            band_buckets,
            band_ranges,
            term_postings,
            name_bigrams,
            page_by_key,
            name_by_key,
        }
    }

    fn page_indices(&self, key: &str) -> &[u32] {
        self.page_by_key.get(key).map(Vec::as_slice).unwrap_or(&[])
    }

    fn name_indices(&self, key: &str) -> &[u32] {
        self.name_by_key.get(key).map(Vec::as_slice).unwrap_or(&[])
    }

    fn name_candidates(
        &self,
        target: &NameProfile,
        scratch: &mut BatchScratch,
        out: &mut Vec<usize>,
    ) {
        out.clear();
        if target.bigrams.is_empty() {
            out.extend(0..scratch.name_marks.len());
            return;
        }
        let generation = scratch.next_name_generation();
        let mut previous = None;
        for &bigram in &target.bigrams {
            if previous == Some(bigram) {
                continue;
            }
            previous = Some(bigram);
            let Some(postings) = self.name_bigrams.get(&bigram) else {
                continue;
            };
            for &raw in postings {
                let index = raw as usize;
                if scratch.name_marks[index] == generation {
                    continue;
                }
                scratch.name_marks[index] = generation;
                out.push(index);
            }
        }
        out.sort_unstable();
    }

    fn content_candidates(
        &self,
        pages: &[PageProfile],
        key: &str,
        targets: &[&PageProfile],
        scratch: &mut BatchScratch,
        out: &mut Vec<usize>,
    ) {
        out.clear();
        let generation = scratch.next_generation();
        for target in targets {
            if let Some(group) = self
                .exact_groups
                .get(&(target.exact_hash, target.body_chars))
            {
                for &raw in group {
                    mark_batch_candidate(pages, raw, key, &mut scratch.marks, generation, out);
                }
            }
            for &block in target.blocks.keys() {
                if let Some(postings) = self.block_postings.get(&block) {
                    for &raw in postings {
                        mark_batch_candidate(pages, raw, key, &mut scratch.marks, generation, out);
                    }
                }
            }
            if let Some(signature) = &target.minhash {
                for (bucket, &(start, end)) in self.band_buckets.iter().zip(&self.band_ranges) {
                    if let Some(postings) = bucket.get(&minhash_band_key(signature, start, end)) {
                        for &raw in postings {
                            mark_batch_candidate(pages, raw, key, &mut scratch.marks, generation, out);
                        }
                    }
                }
            }
        }
        for target in targets {
            for &(term, _) in &target.vector {
                let Some(postings) = self.term_postings.get(&term) else {
                    continue;
                };
                for &(raw, _) in postings {
                    let index = raw as usize;
                    if scratch.term_counts[index] == 0 {
                        scratch.touched_terms.push(raw);
                    }
                    scratch.term_counts[index] = scratch.term_counts[index].saturating_add(1);
                    if scratch.term_counts[index] == TOPIC_MIN_SHARED_TERMS as u32 {
                        mark_batch_candidate(pages, raw, key, &mut scratch.marks, generation, out);
                    }
                }
            }
        }
        for &raw in &scratch.touched_terms {
            scratch.term_counts[raw as usize] = 0;
        }
        scratch.touched_terms.clear();
    }
}

fn mark_batch_candidate(
    pages: &[PageProfile],
    raw: u32,
    key: &str,
    marks: &mut [u32],
    generation: u32,
    candidates: &mut Vec<usize>,
) {
    let index = raw as usize;
    if pages[index].key == key || marks[index] == generation {
        return;
    }
    marks[index] = generation;
    candidates.push(index);
}

struct BatchScratch {
    marks: Vec<u32>,
    generation: u32,
    name_marks: Vec<u32>,
    name_generation: u32,
    term_counts: Vec<u32>,
    touched_terms: Vec<u32>,
    candidates: Vec<usize>,
    name_candidates: Vec<usize>,
}

impl BatchScratch {
    fn new(page_count: usize, name_count: usize) -> Self {
        Self {
            marks: vec![0; page_count],
            generation: 0,
            name_marks: vec![0; name_count],
            name_generation: 0,
            term_counts: vec![0; page_count],
            touched_terms: Vec::new(),
            candidates: Vec::new(),
            name_candidates: Vec::new(),
        }
    }

    fn next_generation(&mut self) -> u32 {
        if self.generation == u32::MAX {
            self.marks.fill(0);
            self.generation = 0;
        }
        self.generation += 1;
        self.generation
    }

    fn next_name_generation(&mut self) -> u32 {
        if self.name_generation == u32::MAX {
            self.name_marks.fill(0);
            self.name_generation = 0;
        }
        self.name_generation += 1;
        self.name_generation
    }
}

impl PageProfile {
    fn build(page: &tine_core::CorpusPage, ignore_blank: bool) -> Option<Self> {
        let mut blocks_text = Vec::new();
        collect_doc_blocks(&page.document.roots, &mut blocks_text);
        // `blocks_text` only holds normalized, non-blank visible text from
        // blocks that are not excluded, so a page containing only empty
        // outline blocks (including blank bullets carrying properties, BOMs
        // or other editor whitespace) is blank here too.
        let blank = blocks_text.is_empty();
        if blank && ignore_blank {
            return None;
        }
        let mut blocks: HashMap<u64, u32> = HashMap::with_capacity(blocks_text.len());
        let mut seq: Vec<(u64, u32)> = Vec::with_capacity(blocks_text.len());
        let mut total_block_chars = 0u32;
        let mut exact_hash = FNV_OFFSET;
        for (index, text) in blocks_text.iter().enumerate() {
            if index > 0 {
                fnv_bytes(&mut exact_hash, b"\n");
            }
            let mut block_hash = FNV_OFFSET;
            let mut len = 0u32;
            for &byte in text.as_bytes() {
                block_hash = (block_hash ^ byte as u64).wrapping_mul(FNV_PRIME);
                exact_hash = (exact_hash ^ byte as u64).wrapping_mul(FNV_PRIME);
                if byte & 0xc0 != 0x80 {
                    len += 1;
                }
            }
            let hash = block_hash;
            blocks.entry(hash).or_insert(len);
            seq.push((hash, len));
            total_block_chars = total_block_chars.saturating_add(len);
        }
        let body_chars = total_block_chars as usize + blocks_text.len().saturating_sub(1);
        if !blank && body_chars < MIN_CONTENT_CHARS {
            return None;
        }
        let block_chars: u32 = blocks.values().sum();
        let positions = block_positions(&seq);
        let max_repeat = positions.values().map(|list| list.len()).max().unwrap_or(1) as u32;
        let tokens = tokenize_blocks_limited(&blocks_text, MAX_TOKENS);
        let minhash = minhash_signature(&tokens).map(Box::new);

        let mut counts: HashMap<u64, u32> = HashMap::with_capacity(tokens.len());
        for &token in &tokens {
            *counts.entry(token).or_insert(0) += 1;
        }
        let mut terms: Vec<(u64, u32)> = counts.into_iter().collect();
        if terms.len() > MAX_TERMS {
            terms.select_nth_unstable_by(MAX_TERMS, |a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
            terms.truncate(MAX_TERMS);
        }
        terms.sort_unstable_by_key(|(term, _)| *term);

        Some(Self {
            key: page_key(&page.name),
            name: page.name.clone(),
            kind: page_kind_name(page.kind),
            exact_hash,
            body_chars: body_chars as u32,
            blocks,
            block_chars,
            seq,
            positions,
            total_block_chars,
            max_repeat,
            minhash,
            terms,
            vector: Vec::new(),
        })
    }
}

impl NameProfile {
    fn build(page: &tine_core::CorpusPage) -> Self {
        let core: Vec<char> = name_core(&page.name).chars().collect();
        let substantive = core.iter().filter(|ch| ch.is_alphabetic()).count() >= 2;
        let bigrams = sorted_bigrams(&core);
        Self {
            key: page_key(&page.name),
            name: page.name.clone(),
            kind: page_kind_name(page.kind),
            core,
            bigrams,
            substantive,
        }
    }

    fn to_cached(&self) -> CachedNameProfile {
        CachedNameProfile {
            key: self.key.clone(),
            name: self.name.clone(),
            kind: self.kind.to_string(),
            core: self.core.clone(),
            substantive: self.substantive,
        }
    }
}

impl CachedNameProfile {
    fn into_profile(self) -> NameProfile {
        let bigrams = sorted_bigrams(&self.core);
        NameProfile {
            key: self.key,
            name: self.name,
            kind: kind_from_cache(&self.kind).unwrap_or("page"),
            core: self.core,
            bigrams,
            substantive: self.substantive,
        }
    }
}

impl NameProfile {
    fn into_cached(self) -> CachedNameProfile {
        CachedNameProfile {
            key: self.key,
            name: self.name,
            kind: self.kind.to_string(),
            core: self.core,
            substantive: self.substantive,
        }
    }
}

impl CachedPageProfile {
    fn into_profile(self) -> PageProfile {
        PageProfile {
            key: self.key,
            name: self.name,
            kind: kind_from_cache(&self.kind).unwrap_or("page"),
            exact_hash: self.exact_hash,
            body_chars: self.body_chars,
            blocks: self.blocks.into_iter().collect(),
            block_chars: self.block_chars,
            seq: self.seq,
            positions: self.positions.into_iter().collect(),
            total_block_chars: self.total_block_chars,
            max_repeat: self.max_repeat,
            minhash: self.minhash.map(|signature| {
                let array: [u64; MINHASH_K] = signature
                    .try_into()
                    .expect("cache decode validates minhash length");
                Box::new(array)
            }),
            vector: if self.weights.len() == self.terms.len() {
                self.terms
                    .iter()
                    .map(|&(term, _)| term)
                    .zip(self.weights)
                    .collect()
            } else {
                Vec::new()
            },
            terms: self.terms,
        }
    }
}

impl PageProfile {
    fn into_cached(self) -> CachedPageProfile {
        let mut blocks: Vec<(u64, u32)> = self.blocks.into_iter().collect();
        blocks.sort_unstable_by_key(|entry| entry.0);
        let mut positions: Vec<(u64, Vec<u32>)> = self.positions.into_iter().collect();
        positions.sort_unstable_by_key(|entry| entry.0);
        CachedPageProfile {
            key: self.key,
            name: self.name,
            kind: self.kind.to_string(),
            exact_hash: self.exact_hash,
            body_chars: self.body_chars,
            blocks,
            block_chars: self.block_chars,
            seq: self.seq,
            positions,
            total_block_chars: self.total_block_chars,
            max_repeat: self.max_repeat,
            minhash: self.minhash.map(|signature| signature.to_vec()),
            terms: self.terms,
            weights: self.vector.into_iter().map(|(_, weight)| weight).collect(),
        }
    }

    fn to_cached(&self) -> CachedPageProfile {
        let mut blocks: Vec<(u64, u32)> = self
            .blocks
            .iter()
            .map(|(&hash, &len)| (hash, len))
            .collect();
        blocks.sort_unstable_by_key(|entry| entry.0);
        let mut positions: Vec<(u64, Vec<u32>)> = self
            .positions
            .iter()
            .map(|(&hash, list)| (hash, list.clone()))
            .collect();
        positions.sort_unstable_by_key(|entry| entry.0);
        CachedPageProfile {
            key: self.key.clone(),
            name: self.name.clone(),
            kind: self.kind.to_string(),
            exact_hash: self.exact_hash,
            body_chars: self.body_chars,
            blocks,
            block_chars: self.block_chars,
            seq: self.seq.clone(),
            positions,
            total_block_chars: self.total_block_chars,
            max_repeat: self.max_repeat,
            minhash: self.minhash.as_ref().map(|signature| signature.to_vec()),
            terms: self.terms.clone(),
            weights: self.vector.iter().map(|&(_, weight)| weight).collect(),
        }
    }
}

impl CachedOverview {
    fn to_data(&self) -> CachedOverviewData {
        CachedOverviewData {
            clusters: self
                .clusters
                .iter()
                .map(|cluster| CachedClusterData {
                    members: cluster.members.clone(),
                    exact: cluster.exact,
                    score: cluster.score,
                })
                .collect(),
            topics: self.topics.clone(),
        }
    }

    fn into_data(self) -> CachedOverviewData {
        CachedOverviewData {
            clusters: self
                .clusters
                .into_iter()
                .map(|cluster| CachedClusterData {
                    members: cluster.members,
                    exact: cluster.exact,
                    score: cluster.score,
                })
                .collect(),
            topics: self.topics,
        }
    }
}

impl CachedOverviewData {
    fn into_runtime(self, page_count: usize) -> Option<CachedOverview> {
        if self
            .clusters
            .iter()
            .any(|cluster| cluster.members.iter().any(|&member| member >= page_count))
            || self
                .topics
                .iter()
                .any(|&(_, left, right)| left >= page_count || right >= page_count)
        {
            return None;
        }
        Some(CachedOverview {
            clusters: self
                .clusters
                .into_iter()
                .map(|cluster| CachedCluster {
                    members: cluster.members,
                    exact: cluster.exact,
                    score: cluster.score,
                })
                .collect(),
            topics: self.topics,
        })
    }
}

fn kind_from_cache(kind: &str) -> Option<&'static str> {
    match kind {
        "page" => Some("page"),
        "journal" => Some("journal"),
        _ => None,
    }
}

fn page_fingerprint(page: &tine_core::CorpusPage) -> u64 {
    let mut hash = FNV_OFFSET;
    fingerprint_str(&mut hash, &page.name);
    fingerprint_str(&mut hash, page_kind_name(page.kind));
    fingerprint_str(
        &mut hash,
        page.document.pre_block.as_deref().unwrap_or(""),
    );
    fingerprint_blocks(&mut hash, &page.document.roots);
    hash
}

fn fingerprint_blocks(hash: &mut u64, blocks: &[DocBlock]) {
    fingerprint_u64(hash, blocks.len() as u64);
    for block in blocks {
        fingerprint_str(hash, block.raw());
        fingerprint_u64(hash, u64::from(block.collapsed()));
        fingerprint_blocks(hash, &block.children);
    }
}

fn fingerprint_str(hash: &mut u64, text: &str) {
    fingerprint_u64(hash, text.len() as u64);
    for &byte in text.as_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn fingerprint_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

/// Normalize a document name for the name-similar row: lowercase, collapse
/// whitespace, and strip duplicate-copy suffixes. Conflict copies such as
/// `ROOT（冲突副本 2026-11-24 1547）` and counters such as `掌柜智库 2` then
/// share the same core as the document they were copied from.
fn name_core(name: &str) -> String {
    let mut core = normalize(name);
    loop {
        let next = strip_conflict_copy_suffix(&core).or_else(|| strip_trailing_copy_suffix(&core));
        match next {
            Some(value) => core = value,
            None => break,
        }
    }
    let trimmed = core.trim();
    if trimmed.len() == core.len() {
        core
    } else {
        trimmed.to_string()
    }
}

fn trim_name_separators(text: &str) -> &str {
    text.trim_end_matches(|ch: char| {
        is_js_whitespace(ch) || matches!(ch, '-' | '_' | '—' | '–' | '·' | '~' | ':' | '：')
    })
}

fn contains_ascii_case_insensitive(haystack: &str, needle: &str) -> bool {
    let needle = needle.as_bytes();
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack
        .as_bytes()
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle))
}

fn strip_conflict_copy_suffix(text: &str) -> Option<String> {
    let trimmed = text.trim_end();
    let last = trimmed.chars().last()?;
    let open = match last {
        '）' => Some('（'),
        ')' => Some('('),
        _ => None,
    };
    if let Some(open) = open {
        if let Some(open_index) = trimmed.char_indices().rev().find(|(_, ch)| *ch == open).map(|(i, _)| i) {
            let inner = &trimmed[open_index + open.len_utf8()..trimmed.len() - last.len_utf8()];
            if inner.contains("冲突")
                || inner.contains("副本")
                || contains_ascii_case_insensitive(inner, "conflict")
                || contains_ascii_case_insensitive(inner, "copy")
            {
                let head = trim_name_separators(&trimmed[..open_index]);
                if !head.is_empty() {
                    return Some(head.to_string());
                }
            }
        }
    }
    if let Some(index) = trimmed.rfind(" 冲突副本") {
        let head = trim_name_separators(&trimmed[..index]);
        if !head.is_empty() {
            return Some(head.to_string());
        }
    }
    None
}

fn strip_trailing_copy_suffix(text: &str) -> Option<String> {
    let trimmed = text.trim_end();
    let last = trimmed.chars().last()?;
    let open = match last {
        '）' => Some('（'),
        ')' => Some('('),
        _ => None,
    };
    if let Some(open) = open {
        if let Some(open_index) = trimmed.char_indices().rev().find(|(_, ch)| *ch == open).map(|(i, _)| i) {
            let inner = &trimmed[open_index + open.len_utf8()..trimmed.len() - last.len_utf8()];
            let inner = inner.trim();
            if !inner.is_empty()
                && inner.chars().count() <= 3
                && inner.chars().all(|ch| ch.is_ascii_digit())
            {
                let head = trim_name_separators(&trimmed[..open_index]);
                if !head.is_empty() && head.chars().any(|ch| ch.is_alphabetic()) {
                    return Some(head.to_string());
                }
            }
        }
    }
    let mut digit_start = trimmed.len();
    for (index, ch) in trimmed.char_indices().rev() {
        if ch.is_ascii_digit() {
            digit_start = index;
        } else {
            break;
        }
    }
    if digit_start < trimmed.len() && trimmed[digit_start..].chars().count() <= 3 && digit_start > 0 {
        let before = &trimmed[..digit_start];
        if before
            .chars()
            .last()
            .is_some_and(|ch| is_js_whitespace(ch) || matches!(ch, '-' | '_' | '#'))
        {
            let head = trim_name_separators(before);
            if !head.is_empty() && head.chars().any(|ch| ch.is_alphabetic()) {
                return Some(head.to_string());
            }
        }
    }
    for marker in [" copy", "-copy", "_copy", " 副本", "-副本", "_副本", "副本"] {
        if let Some(head) = trimmed.strip_suffix(marker) {
            let head = trim_name_separators(head);
            if !head.is_empty() && head.chars().any(|ch| ch.is_alphabetic()) {
                return Some(head.to_string());
            }
        }
    }
    None
}

/// Score two normalized document-name cores in 0..=1, or `None` when they are
/// not similar. Exact cores (including conflict/copy suffixes) score 1.0;
/// meaningful containment and fuzzy edit/bigram matches follow a threshold.
fn name_similarity(a: &NameProfile, b: &NameProfile) -> Option<f32> {
    if a.core.is_empty() || b.core.is_empty() {
        return None;
    }
    if a.core == b.core {
        return Some(1.0);
    }
    let (shorter, longer, shorter_bigrams, longer_bigrams) = if a.core.len() <= b.core.len() {
        (&a.core, &b.core, &a.bigrams, &b.bigrams)
    } else {
        (&b.core, &a.core, &b.bigrams, &a.bigrams)
    };
    let shorter_len = shorter.len();
    let longer_len = longer.len();
    // Both the containment shortcut (>= 0.5) and the edit/dice threshold
    // (>= NAME_THRESHOLD) are impossible below half the longer name's length.
    if (shorter_len as f32 / longer_len as f32) < 0.5 {
        return None;
    }
    if shorter_len >= 2
        && longer.windows(shorter_len).any(|window| window == shorter.as_slice())
        && shorter_len as f32 / longer_len as f32 >= 0.5
    {
        let ratio = shorter_len as f32 / longer_len as f32;
        return Some((0.75 + 0.25 * ratio).min(0.95));
    }
    let length_ratio = shorter_len as f32 / longer_len as f32;
    if length_ratio < NAME_THRESHOLD {
        return None;
    }
    let edit = 1.0 - levenshtein_chars(shorter, longer) as f32 / longer_len as f32;
    let dice = bigram_dice_sorted(shorter_bigrams, longer_bigrams);
    let score = edit.max(dice);
    (score >= NAME_THRESHOLD).then_some(score)
}

const LEVENSHTEIN_STACK_CELLS: usize = 64;

fn levenshtein_chars(a: &[char], b: &[char]) -> usize {
    if b.len() < LEVENSHTEIN_STACK_CELLS {
        let mut previous = [0usize; LEVENSHTEIN_STACK_CELLS];
        let mut current = [0usize; LEVENSHTEIN_STACK_CELLS];
        levenshtein_into(a, b, &mut previous[..=b.len()], &mut current[..=b.len()])
    } else {
        let mut previous = vec![0usize; b.len() + 1];
        let mut current = vec![0usize; b.len() + 1];
        levenshtein_into(a, b, &mut previous, &mut current)
    }
}

fn levenshtein_into<'a>(
    a: &[char],
    b: &[char],
    mut previous: &'a mut [usize],
    mut current: &'a mut [usize],
) -> usize {
    for (j, cell) in previous.iter_mut().enumerate() {
        *cell = j;
    }
    for (i, left) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, right) in b.iter().enumerate() {
            let substitution = previous[j] + usize::from(left != right);
            current[j + 1] = (previous[j + 1] + 1).min(current[j] + 1).min(substitution);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

fn sorted_bigrams(chars: &[char]) -> Vec<(char, char)> {
    let mut bigrams: Vec<(char, char)> = chars.windows(2).map(|pair| (pair[0], pair[1])).collect();
    bigrams.sort_unstable();
    bigrams
}

fn bigram_dice_sorted(left: &[(char, char)], right: &[(char, char)]) -> f32 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let (mut i, mut j, mut shared) = (0usize, 0usize, 0usize);
    while i < left.len() && j < right.len() {
        match left[i].cmp(&right[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                shared += 1;
                i += 1;
                j += 1;
            }
        }
    }
    (2.0 * shared as f32) / (left.len() + right.len()) as f32
}

/// Block Dice coefficient (character-weighted) and MinHash Jaccard estimate,
/// whichever is larger.
fn near_score(a: &PageProfile, b: &PageProfile) -> f32 {
    let (small, large) = if a.blocks.len() <= b.blocks.len() {
        (&a.blocks, &b.blocks)
    } else {
        (&b.blocks, &a.blocks)
    };
    let mut common = 0u32;
    let mut shared_blocks = 0usize;
    for (hash, len) in small {
        if large.contains_key(hash) {
            common += *len;
            shared_blocks += 1;
        }
    }
    let total = a.block_chars + b.block_chars;
    let dice = if total > 0 {
        (2.0 * common as f32) / total as f32
    } else {
        0.0
    };
    let minhash = match (&a.minhash, &b.minhash) {
        (Some(x), Some(y)) => {
            let equal = x.iter().zip(y.iter()).filter(|(l, r)| l == r).count();
            equal as f32 / MINHASH_K as f32
        }
        _ => 0.0,
    };
    let base = dice.max(minhash);
    if base >= NEAR_THRESHOLD {
        return base;
    }
    // A contiguous run needs at least two shared blocks (one shared block
    // repeated at least twice in both pages can also form a run).
    if shared_blocks == 0
        || (shared_blocks == 1 && a.max_repeat.min(b.max_repeat) < MIN_RUN_BLOCKS as u32)
    {
        return base;
    }
    let shorter = a.total_block_chars.min(b.total_block_chars).max(1) as f32;
    let longer = a.total_block_chars.max(b.total_block_chars).max(1) as f32;
    let repeat_bound = common.saturating_mul(a.max_repeat.min(b.max_repeat));
    if repeat_bound < MIN_RUN_CHARS as u32
        || (repeat_bound as f32) / shorter < MIN_RUN_COVERAGE
        || (repeat_bound as f32) / longer < MIN_RUN_COVERAGE
    {
        return base;
    }
    // A contiguous run of identical blocks counts on its own, even when the
    // rest of the pages is unrelated and the global overlap stays low.
    let (run_blocks, run_chars) = longest_common_block_run(&a.seq, &b.positions);
    if run_blocks < MIN_RUN_BLOCKS || run_chars < MIN_RUN_CHARS as u32 {
        return base;
    }
    let coverage = (run_chars as f32 / shorter).min(1.0);
    let longer_coverage = (run_chars as f32 / longer).min(1.0);
    if coverage < MIN_RUN_COVERAGE || longer_coverage < MIN_RUN_COVERAGE {
        return base;
    }
    base.max(NEAR_THRESHOLD + (1.0 - NEAR_THRESHOLD) * coverage)
}

fn page_kind_name(kind: PageKind) -> &'static str {
    match kind {
        PageKind::Journal => "journal",
        PageKind::Page => "page",
    }
}

fn hash_str_and_chars(text: &str) -> (u64, u32) {
    let mut hash = FNV_OFFSET;
    let mut chars = 0u32;
    for &byte in text.as_bytes() {
        hash = (hash ^ byte as u64).wrapping_mul(FNV_PRIME);
        if byte & 0xc0 != 0x80 {
            chars += 1;
        }
    }
    (hash, chars)
}

fn block_seq_into(texts: &[String], out: &mut Vec<(u64, u32)>) {
    out.clear();
    out.reserve(texts.len());
    for text in texts {
        out.push(hash_str_and_chars(text));
    }
}

fn block_seq(texts: &[String]) -> Vec<(u64, u32)> {
    let mut seq = Vec::with_capacity(texts.len());
    block_seq_into(texts, &mut seq);
    seq
}

fn block_positions(seq: &[(u64, u32)]) -> HashMap<u64, Vec<u32>> {
    let mut positions: HashMap<u64, Vec<u32>> = HashMap::with_capacity(seq.len());
    for (index, &(hash, _)) in seq.iter().enumerate() {
        positions
            .entry(hash)
            .or_default()
            .push(index as u32);
    }
    positions
}


/// Longest contiguous run of identical block hashes between `seq` and the
/// positions of the other page's block sequence. Returns (blocks, characters)
/// of the run with the most matched characters. Cost O(matching index pairs).
fn longest_common_block_run(
    seq: &[(u64, u32)],
    other_positions: &HashMap<u64, Vec<u32>>,
) -> (usize, u32) {
    let mut best_blocks = 0usize;
    let mut best_chars = 0u32;
    // Both `previous` and `matches` are sorted by position, so a linear merge
    // finds the predecessor occurrence without allocating a hash map per block.
    let mut previous: Vec<(u32, usize, u32)> = Vec::new();
    let mut current: Vec<(u32, usize, u32)> = Vec::new();
    for &(hash, len) in seq {
        let Some(matches) = other_positions.get(&hash) else {
            previous.clear();
            continue;
        };
        current.clear();
        let mut prev_index = 0usize;
        for &index in matches {
            let (mut blocks, mut chars) = (1usize, len);
            if index > 0 {
                let wanted = index - 1;
                while prev_index < previous.len() && previous[prev_index].0 < wanted {
                    prev_index += 1;
                }
                if let Some(&(position, prev_blocks, prev_chars)) = previous.get(prev_index) {
                    if position == wanted {
                        blocks = prev_blocks + 1;
                        chars = prev_chars + len;
                    }
                }
            }
            if chars > best_chars || (chars == best_chars && blocks > best_blocks) {
                best_chars = chars;
                best_blocks = blocks;
            }
            current.push((index, blocks, chars));
        }
        std::mem::swap(&mut previous, &mut current);
    }
    (best_blocks, best_chars)
}

/// Paste-time duplicate lookup: find pages containing a contiguous run of
/// blocks identical to `blocks` (raw pasted block texts, cleaned the same way
/// as parsed page blocks). `exclude_page` skips the page being edited so a
/// paste only reports duplicate content in other pages. Matches are sorted by
/// matched-run coverage then run size, capped at [`MAX_NEAR`].
pub fn block_sequence_matches(
    view: &WholeGraph,
    blocks: &[String],
    exclude_page: Option<&str>,
) -> Vec<SimilarBlockMatchWire> {
    let pasted: Vec<String> = blocks
        .iter()
        .map(|raw| normalize_pasted_block(raw))
        .filter(|text| !text.is_empty())
        .collect();
    if pasted.len() < MIN_RUN_BLOCKS {
        return Vec::new();
    }
    let pasted_seq = block_seq(&pasted);
    let pasted_total: u32 = pasted_seq.iter().map(|&(_, len)| len).sum();
    if pasted_total < MIN_RUN_CHARS as u32 {
        return Vec::new();
    }
    let excluded = exclude_page.map(page_key);
    let pasted_hashes: HashSet<u64> = pasted_seq.iter().map(|&(hash, _)| hash).collect();
    let corpus = view.corpus(None, true);
    let mut matches = Vec::new();
    let mut page_blocks = Vec::new();
    for page in &corpus.pages {
        let key = page_key(&page.name);
        if excluded.as_deref() == Some(key.as_str()) {
            continue;
        }
        page_blocks.clear();
        collect_doc_blocks(&page.document.roots, &mut page_blocks);
        if page_blocks.len() < MIN_RUN_BLOCKS {
            continue;
        }
        let mut page_positions: HashMap<u64, Vec<u32>> =
            HashMap::with_capacity(pasted_hashes.len().min(page_blocks.len()));
        let mut page_total = 0u32;
        for (index, text) in page_blocks.iter().enumerate() {
            let (hash, len) = hash_str_and_chars(text);
            page_total = page_total.saturating_add(len);
            if pasted_hashes.contains(&hash) {
                page_positions.entry(hash).or_default().push(index as u32);
            }
        }
        if page_positions.is_empty() {
            continue;
        }
        let (run_blocks, run_chars) = longest_common_block_run(&pasted_seq, &page_positions);
        if run_blocks < MIN_RUN_BLOCKS || run_chars < MIN_RUN_CHARS as u32 {
            continue;
        }
        let shorter = pasted_total.min(page_total).max(1) as f32;
        matches.push(SimilarBlockMatchWire {
            name: page.name.clone(),
            kind: page_kind_name(page.kind),
            matched_blocks: run_blocks,
            matched_chars: run_chars as usize,
            score: round3((run_chars as f32 / shorter).min(1.0)),
        });
    }
    matches.sort_by(|left, right| {
        right
            .score
            .total_cmp(&left.score)
            .then_with(|| right.matched_chars.cmp(&left.matched_chars))
            .then_with(|| right.matched_blocks.cmp(&left.matched_blocks))
            .then_with(|| left.name.cmp(&right.name))
            .then_with(|| left.kind.cmp(right.kind))
    });
    matches.truncate(MAX_NEAR);
    matches
}

/// Normalize a pasted raw block so it compares with a parsed page's visible
/// block text: drop Logseq `key:: value` property lines and the leading
/// heading/list marker, then use the shared whitespace/case normalizer.
fn normalize_pasted_block(raw: &str) -> String {
    let mut lines = Vec::new();
    for (index, line) in raw.lines().map(js_trim).filter(|line| !line.is_empty()).enumerate() {
        if let Some((key, _)) = line.split_once("::") {
            let key = js_trim(key);
            if !key.is_empty()
                && key
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
            {
                continue;
            }
        }
        let line = js_trim_start(line.trim_start_matches('>'));
        let text = if index == 0 {
            strip_block_marker(line)
        } else {
            line
        };
        if !js_blank(text) {
            lines.push(text);
        }
    }
    normalize(&lines.join("\n"))
}

fn strip_block_marker(line: &str) -> &str {
    let rest = js_trim_start(line);
    if let Some(after) = rest.strip_prefix('#') {
        let hashes = after.chars().take_while(|&ch| ch == '#').count();
        if hashes <= 5 {
            let tail = &after[hashes..];
            if tail.is_empty() || tail.chars().next().is_some_and(is_js_whitespace) {
                return js_trim_start(tail);
            }
        }
    }
    for marker in ["-", "+", "*"] {
        if let Some(tail) = rest.strip_prefix(marker) {
            if tail.is_empty() || tail.chars().next().is_some_and(is_js_whitespace) {
                return js_trim_start(tail);
            }
        }
    }
    let digits = rest.chars().take_while(|ch| ch.is_ascii_digit()).count();
    if digits > 0 {
        let tail = &rest[digits..];
        if let Some(tail) = tail
            .strip_prefix('.')
            .or_else(|| tail.strip_prefix(')'))
            .filter(|tail| tail.is_empty() || tail.chars().next().is_some_and(is_js_whitespace))
        {
            return js_trim_start(tail);
        }
    }
    rest
}

fn js_trim_start(text: &str) -> &str {
    text.trim_start_matches(is_js_whitespace)
}

fn cosine(a: &[(u64, f32)], b: &[(u64, f32)]) -> (f32, usize) {
    let (mut i, mut j, mut dot, mut shared) = (0usize, 0usize, 0.0f32, 0usize);
    while i < a.len() && j < b.len() {
        match a[i].0.cmp(&b[j].0) {
            std::cmp::Ordering::Equal => {
                dot += a[i].1 * b[j].1;
                shared += 1;
                i += 1;
                j += 1;
            }
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
        }
    }
    (dot, shared)
}

fn collect_doc_blocks(roots: &[DocBlock], out: &mut Vec<String>) {
    let mut stack: Vec<&DocBlock> = roots.iter().rev().collect();
    while let Some(block) = stack.pop() {
        // A block marked `tine.ignore-duplicates:: true` and everything nested
        // under it are scaffolding (for example the template's root "查询"
        // block with its generated query macros), not authored duplicate
        // content. Unmarked blocks at any depth, query macros included, count.
        if ignores_duplicates(block) {
            continue;
        }
        let visible = block.visible_text();
        let text = normalize(visible);
        if !text.is_empty() && !hash_only_block(&text) {
            out.push(text);
        }
        for child in block.children.iter().rev() {
            stack.push(child);
        }
    }
}

/// After normalization, only empty outline heading markers (`#` through
/// `######`) remain blank; whitespace and editor markers were trimmed or
/// collapsed by normalization in the same pass.
fn hash_only_block(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.first() != Some(&b'#') {
        return false;
    }
    let hashes = bytes.iter().take_while(|&&byte| byte == b'#').count();
    hashes <= 6 && hashes == bytes.len()
}

fn ignores_duplicates(block: &DocBlock) -> bool {
    block.properties().iter().any(|(key, value)| {
        tine_core::doc::property_key_norm(key) == IGNORE_DUPLICATES_PROPERTY
            && !{
                let value = value.trim();
                value.eq_ignore_ascii_case("false")
                    || value.eq_ignore_ascii_case("no")
                    || value == "0"
                    || value.eq_ignore_ascii_case("off")
            }
    })
}

/// Lowercase + collapse whitespace runs to one space + trim. Punctuation and
/// inline markup stay so "almost the same" text still differs in fingerprints.
fn normalize(text: &str) -> String {
    if text.is_ascii() {
        let mut out = String::with_capacity(text.len());
        let mut pending_space = false;
        for &byte in text.as_bytes() {
            if byte.is_ascii_whitespace() {
                pending_space = !out.is_empty();
            } else {
                if pending_space {
                    out.push(' ');
                    pending_space = false;
                }
                out.push(byte.to_ascii_lowercase() as char);
            }
        }
        return out;
    }
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.chars() {
        let whitespace = if ch.is_ascii() {
            ch.is_ascii_whitespace()
        } else {
            is_js_whitespace(ch)
        };
        if whitespace {
            pending_space = !out.is_empty();
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            if ch.is_ascii() {
                out.push(ch.to_ascii_lowercase());
            } else {
                for lower in ch.to_lowercase() {
                    out.push(lower);
                }
            }
        }
    }
    out
}

fn fnv_bytes(hash: &mut u64, bytes: &[u8]) {
    for &byte in bytes {
        *hash ^= byte as u64;
        *hash = hash.wrapping_mul(FNV_PRIME);
    }
}

fn hash_str(text: &str) -> u64 {
    let mut hash = FNV_OFFSET;
    fnv_bytes(&mut hash, text.as_bytes());
    hash
}

const fn mix64(mut value: u64) -> u64 {
    value = value.wrapping_add(0x9e37_79b9_7f4a_7c15);
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    value ^ (value >> 31)
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3040..=0x30ff | 0x3400..=0x4dbf | 0x4e00..=0x9fff | 0xac00..=0xd7af | 0xf900..=0xfaff
    )
}

fn tokenize_blocks_limited(blocks: &[String], limit: usize) -> Vec<u64> {
    let mut tokens = Vec::with_capacity(limit);
    let mut word = String::new();
    let mut word_chars = 0usize;
    let mut cjk: Vec<char> = Vec::new();
    for text in blocks {
        for ch in text.chars() {
            if tokens.len() >= limit {
                break;
            }
            if is_cjk(ch) {
                flush_word(&mut word, &mut word_chars, &mut tokens, limit);
                cjk.push(ch);
            } else if ch.is_alphanumeric() {
                flush_cjk(&mut cjk, &mut tokens, limit);
                for lower in ch.to_lowercase() {
                    word.push(lower);
                    word_chars += 1;
                }
            } else {
                flush_word(&mut word, &mut word_chars, &mut tokens, limit);
                flush_cjk(&mut cjk, &mut tokens, limit);
            }
        }
        if tokens.len() >= limit {
            break;
        }
        flush_word(&mut word, &mut word_chars, &mut tokens, limit);
        flush_cjk(&mut cjk, &mut tokens, limit);
    }
    tokens.truncate(limit);
    tokens
}

fn flush_word(word: &mut String, word_chars: &mut usize, tokens: &mut Vec<u64>, limit: usize) {
    if tokens.len() < limit && *word_chars >= 2 && !is_stopword(word) {
        tokens.push(hash_str(word));
    }
    word.clear();
    *word_chars = 0;
}

fn flush_cjk(chars: &mut Vec<char>, tokens: &mut Vec<u64>, limit: usize) {
    if chars.is_empty() {
        return;
    }
    if chars.len() == 1 {
        let mut buffer = [0u8; 4];
        let text = chars[0].encode_utf8(&mut buffer);
        if tokens.len() < limit && !is_stopword(text) {
            tokens.push(hash_str(text));
        }
    } else {
        let mut pair = [0u8; 8];
        for window in chars.windows(2) {
            if tokens.len() >= limit {
                break;
            }
            let mut first = [0u8; 4];
            let mut second = [0u8; 4];
            let first_bytes = window[0].encode_utf8(&mut first).as_bytes();
            let second_bytes = window[1].encode_utf8(&mut second).as_bytes();
            pair[..first_bytes.len()].copy_from_slice(first_bytes);
            let split = first_bytes.len();
            pair[split..split + second_bytes.len()].copy_from_slice(second_bytes);
            let text = std::str::from_utf8(&pair[..split + second_bytes.len()])
                .expect("encoded chars are valid UTF-8");
            if !is_stopword(text) {
                tokens.push(hash_str(text));
            }
        }
    }
    chars.clear();
}

fn is_stopword(word: &str) -> bool {
    matches!(
        word,
        "an" | "and"
            | "are"
            | "as"
            | "at"
            | "be"
            | "been"
            | "but"
            | "by"
            | "can"
            | "could"
            | "did"
            | "do"
            | "does"
            | "for"
            | "from"
            | "had"
            | "has"
            | "have"
            | "he"
            | "her"
            | "his"
            | "how"
            | "if"
            | "in"
            | "into"
            | "is"
            | "it"
            | "its"
            | "me"
            | "my"
            | "no"
            | "not"
            | "of"
            | "on"
            | "or"
            | "our"
            | "she"
            | "so"
            | "that"
            | "the"
            | "their"
            | "them"
            | "then"
            | "there"
            | "these"
            | "they"
            | "this"
            | "to"
            | "was"
            | "we"
            | "were"
            | "what"
            | "when"
            | "where"
            | "which"
            | "who"
            | "will"
            | "with"
            | "would"
            | "you"
            | "your"
            | "我们"
            | "这个"
            | "那个"
            | "一个"
            | "可以"
            | "没有"
            | "就是"
            | "如果"
            | "因为"
            | "所以"
            | "但是"
            | "然后"
            | "还是"
            | "以及"
            | "或者"
            | "不是"
            | "这些"
            | "那些"
            | "什么"
            | "怎么"
            | "如何"
            | "已经"
    )
}

fn minhash_band_key(signature: &[u64; MINHASH_K], start: usize, end: usize) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for &value in &signature[start..end] {
        hash ^= value.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        hash = hash.rotate_left(27).wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

const MINHASH_SEEDS: [u64; MINHASH_K] = {
    let mut seeds = [0u64; MINHASH_K];
    let mut i = 0;
    while i < MINHASH_K {
        seeds[i] = mix64(
            0x243f_6a88_85a3_08d3 ^ (i as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15),
        );
        i += 1;
    }
    seeds
};

fn minhash_signature(tokens: &[u64]) -> Option<[u64; MINHASH_K]> {
    if tokens.len() < 3 {
        return None;
    }
    let window_count = tokens.len() - 2;
    let mut signature = [u64::MAX; MINHASH_K];
    let step = window_count.div_ceil(MAX_SHINGLES);
    for index in (0..window_count).step_by(step) {
        let shingle = mix64(
            tokens[index]
                ^ tokens[index + 1].rotate_left(21)
                ^ tokens[index + 2].rotate_left(42),
        );
        for i in 0..MINHASH_K {
            let value = mix64(shingle ^ MINHASH_SEEDS[i]);
            if value < signature[i] {
                signature[i] = value;
            }
        }
    }
    Some(signature)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_index(pages: &[(&str, &str)]) -> SimilarIndex {
        build_index_with(pages, true)
    }

    fn build_index_with(pages: &[(&str, &str)], ignore_blank: bool) -> SimilarIndex {
        let files: Vec<(String, Vec<u8>)> = pages
            .iter()
            .map(|(name, body)| (format!("pages/{name}.md"), body.as_bytes().to_vec()))
            .collect();
        let (graph, _) = WholeGraph::from_files(files, Vec::new(), true).unwrap();
        SimilarIndex::build_with_options(&graph, ignore_blank)
    }

    #[test]
    fn minhash_bands_cover_every_threshold_pair() {
        let min_equal = (NEAR_THRESHOLD * MINHASH_K as f32).ceil() as usize;
        let band_count = MINHASH_K - min_equal + 1;
        let ranges: Vec<(usize, usize)> = (0..band_count)
            .map(|band| {
                (
                    band * MINHASH_K / band_count,
                    (band + 1) * MINHASH_K / band_count,
                )
            })
            .collect();
        let mut signature = [0u64; MINHASH_K];
        for (index, value) in signature.iter_mut().enumerate() {
            *value = index as u64;
        }
        // Exactly `min_equal` equal positions must always share a full band.
        let mut other = signature;
        for slot in other.iter_mut().skip(MINHASH_K - min_equal) {
            *slot += 1000;
        }
        assert!(
            ranges.iter().any(|&(start, end)| {
                minhash_band_key(&signature, start, end)
                    == minhash_band_key(&other, start, end)
            }),
            "signatures agreeing on {min_equal} positions must share a band"
        );
        assert_eq!(
            band_count,
            MINHASH_K - min_equal + 1,
            "pigeonhole band count must remain exact"
        );
    }

    #[test]
    fn exact_copies_ignore_case_whitespace_and_properties() {
        let index = build_index(&[
            (
                "Alpha",
                "- The release checklist covers sync\n  id:: 11111111-1111-4111-8111-111111111111\n- verify every workspace\n- run the full test suite\n",
            ),
            (
                "Beta",
                "- the   RELEASE checklist covers sync\n- verify every workspace\n- run the full test suite\n",
            ),
            ("Gamma", "- cooking tomato soup\n- simmer onions and garlic\n"),
        ]);
        let items = index.similar_to("alpha", MAX_NEAR, MAX_TOPIC);
        assert_eq!(
            items,
            vec![SimilarPageWire {
                name: "Beta".into(),
                kind: "page",
                relation: "exact",
                score: 1.0,
            }]
        );
    }

    #[test]
    fn batch_wire_matches_individual_lookups_in_input_order() {
        let index = build_index(&[
            (
                "Alpha",
                "- The release checklist covers sync\n- verify every workspace\n- run the full test suite\n",
            ),
            (
                "Beta",
                "- The release checklist covers sync\n- verify every workspace\n- run the full test suite\n",
            ),
            ("Gamma", "- cooking tomato soup\n- simmer onions and garlic\n"),
            (
                "Alpha Notes",
                "- release checklist sync notes\n- workspace verification log\n- full suite results\n",
            ),
            (
                "Zeta Blend",
                "- release sync verify workspace\n- full test checklist suite run\n",
            ),
        ]);
        let names = vec![
            "Gamma".to_string(),
            "Missing".to_string(),
            "Alpha".to_string(),
            "Alpha Notes".to_string(),
            "Zeta Blend".to_string(),
            "Alpha".to_string(),
        ];
        let expected: Vec<SimilarPagesWire> =
            names.iter().map(|name| similar_pages_wire(&index, name)).collect();
        assert_eq!(similar_pages_batch_wire(&index, &names), expected);
        assert!(similar_pages_batch_wire(&index, &[]).is_empty());
    }

    #[test]
    fn ignore_duplicates_property_excludes_block_and_subtree_from_duplicate_detection() {
        let query_body = "  collapsed:: true\n\t- {{tine-query @page and namespace = <% current page %> {:title \"当前页面的直接子页面（命名空间）\"}}}\n\t- {{tine-query @page and prop('tags') = <% current page %> and not name = <% current page %> {:title \"所有 tags 引用了当前页面的页面\"}}}\n\t- {{tine-query @block and page.name = <% current page %> and any(direct_refs, true) {:title \"🔀 出链\"}}}\n";
        let journal_body = "- 后台服务所有快捷键默认关闭，外部存储路径默认是工作空间根目录下的子文件夹，局域网同步数据放在对应子目录。\n";
        let page_body = "- 参考\n\t- `typing.NotRequired` 是 Python 3.11 引入的类型注解构造，用于 TypedDict，显式标记某个键可以不存在。\n\t- Optional 表示键必须存在但值可以为 None，两者含义不同。\n";

        // Marked query block: the block and its generated query children are ignored.
        let marked_journal = format!("- 查询\n  tine.ignore-duplicates:: true\n{query_body}{journal_body}");
        let marked_page = format!("- 查询\n  tine.ignore-duplicates:: true\n{query_body}{page_body}");
        let index = build_index(&[("DayNote", &marked_journal), ("NotRequired", &marked_page)]);
        let items = index.similar_to("DayNote", MAX_NEAR, MAX_TOPIC);
        assert!(
            !items.iter().any(|item| item.name == "NotRequired"
                && matches!(item.relation, "exact" | "near")),
            "{items:?}"
        );

        // Without the property the same shared query blocks count as duplicates.
        let journal = format!("- 查询\n{query_body}{journal_body}");
        let page = format!("- 查询\n{query_body}{page_body}");
        let counted = build_index(&[("DayNote", &journal), ("NotRequired", &page)]);
        let counted_items = counted.similar_to("DayNote", MAX_NEAR, MAX_TOPIC);
        assert!(
            counted_items
                .iter()
                .any(|item| item.name == "NotRequired" && item.relation == "near"),
            "{counted_items:?}"
        );

        // An explicit false value turns the exclusion off for that block.
        let disabled_journal =
            format!("- 查询\n  tine.ignore-duplicates:: false\n{query_body}{journal_body}");
        let disabled_page =
            format!("- 查询\n  tine.ignore-duplicates:: false\n{query_body}{page_body}");
        let disabled = build_index(&[("DayNote", &disabled_journal), ("NotRequired", &disabled_page)]);
        let disabled_items = disabled.similar_to("DayNote", MAX_NEAR, MAX_TOPIC);
        assert!(
            disabled_items
                .iter()
                .any(|item| item.name == "NotRequired" && item.relation == "near"),
            "{disabled_items:?}"
        );
    }

    #[test]
    fn near_duplicate_with_one_changed_block() {
        let base: String = (0..10)
            .map(|i| format!("- section {i} explains the workflow step {i} in detail\n"))
            .collect();
        let changed = base.replace(
            "- section 7 explains the workflow step 7 in detail",
            "- section 7 now points at a completely different procedure",
        );
        let index = build_index(&[("Origin", &base), ("Copy", &changed)]);
        let items = index.similar_to("Origin", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].name, "Copy");
        assert_eq!(items[0].relation, "near");
        assert!(items[0].score >= 0.8 && items[0].score < 1.0, "{items:?}");
    }

    #[test]
    fn topic_neighbours_share_vocabulary_without_duplicate_blocks() {
        let index = build_index(&[
            (
                "Ownership",
                "- Rust ownership and borrowing keep memory safety\n- Lifetimes prevent dangling references in safe code\n",
            ),
            (
                "Borrowing",
                "- Memory safety in Rust depends on ownership rules\n- Borrowing and lifetimes stop dangling references\n",
            ),
            (
                "Soup",
                "- tomato soup needs onions garlic and basil\n- simmer gently until the vegetables soften\n",
            ),
        ]);
        let items = index.similar_to("Ownership", MAX_NEAR, MAX_TOPIC);
        assert!(
            items.iter().any(|item| item.name == "Borrowing" && item.relation == "topic"),
            "{items:?}"
        );
        assert!(!items.iter().any(|item| item.name == "Soup"), "{items:?}");
    }

    #[test]
    fn similar_document_names_are_listed_separately_from_content_relations() {
        let index = build_index(&[
            ("掌柜智库", "- alpha unique content one\n- alpha unique content two\n"),
            ("掌柜智库 2", "- beta completely different text\n- beta second paragraph\n"),
            ("ROOT", "- root page content one\n- root page content two\n"),
            (
                "ROOT（冲突副本 2026-11-24 1547）",
                "- another root version\n- totally different words\n",
            ),
            ("2026/12/24", "- daily entry one\n- daily entry two\n"),
            ("2026/12/25", "- other daily entry\n- other daily words\n"),
        ]);
        let items = index.similar_to("掌柜智库", MAX_NEAR, MAX_TOPIC);
        let numbered = items
            .iter()
            .find(|item| item.name == "掌柜智库 2")
            .expect("numbered copy should be listed");
        assert_eq!(numbered.relation, "name", "{items:?}");
        assert_eq!(numbered.score, 1.0, "{items:?}");

        let root_items = index.similar_to("ROOT", MAX_NEAR, MAX_TOPIC);
        let conflict = root_items
            .iter()
            .find(|item| item.name.starts_with("ROOT（冲突副本"))
            .expect("conflict copy should be listed");
        assert_eq!(conflict.relation, "name", "{root_items:?}");
        assert_eq!(conflict.score, 1.0, "{root_items:?}");

        let date_items = index.similar_to("2026/12/24", MAX_NEAR, MAX_TOPIC);
        assert!(
            date_items.iter().all(|item| item.relation != "name"),
            "digit-only date names must not match each other: {date_items:?}"
        );
    }

    #[test]
    fn similar_name_rows_do_not_repeat_content_duplicates() {
        let body = "- shared release content with enough words\n- another shared line for duplicate identity\n";
        let index = build_index(&[
            ("ROOT", body),
            ("ROOT（冲突副本 2026-11-24 1547）", body),
        ]);
        let items = index.similar_to("ROOT", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].relation, "exact", "{items:?}");
    }

    #[test]
    fn short_pages_and_self_are_never_reported() {
        let index = build_index(&[
            ("Stub", "- TODO\n"),
            ("Empty", "- \n"),
            ("Real", "- a real page with enough content to index\n"),
        ]);
        assert!(index.similar_to("Stub", MAX_NEAR, MAX_TOPIC).is_empty());
        assert!(index.similar_to("Real", MAX_NEAR, MAX_TOPIC).is_empty());
        assert!(index.similar_to("Missing", MAX_NEAR, MAX_TOPIC).is_empty());
    }

    #[test]
    fn blank_pages_are_excluded_by_default_and_count_when_the_option_is_off() {
        let pages = [
            ("Blank A", "- \n"),
            ("Blank B", "\n\n"),
            (
                "Ignored",
                "- 查询\n  tine.ignore-duplicates:: true\n\t- generated query content\n",
            ),
            ("Stub", "- TODO\n"),
            ("Real", "- a real page with enough content to index\n"),
        ];

        let ignored = build_index(&pages);
        for name in ["Blank A", "Blank B", "Ignored"] {
            let items = ignored.similar_to(name, MAX_NEAR, MAX_TOPIC);
            assert!(
                items.iter().all(|item| item.relation == "name"),
                "{name}: {items:?}"
            );
        }
        assert!(similar_overview_wire(&ignored).clusters.is_empty());

        let counted = build_index_with(&pages, false);
        let items = counted.similar_to("Blank A", MAX_NEAR, MAX_TOPIC);
        let names: Vec<&str> = items.iter().map(|item| item.name.as_str()).collect();
        assert_eq!(names, vec!["Blank B", "Ignored"], "{items:?}");
        assert!(items.iter().all(|item| item.relation == "exact" && item.score == 1.0));
        assert!(counted.similar_to("Stub", MAX_NEAR, MAX_TOPIC).is_empty());
        assert!(counted.similar_to("Real", MAX_NEAR, MAX_TOPIC).is_empty());

        let overview = similar_overview_wire(&counted);
        assert_eq!(overview.clusters.len(), 1, "{overview:?}");
        assert_eq!(overview.clusters[0].relation, "exact");
        let cluster: Vec<&str> = overview.clusters[0]
            .pages
            .iter()
            .map(|page| page.name.as_str())
            .collect();
        assert_eq!(cluster, vec!["Blank A", "Blank B", "Ignored"]);
        assert!(overview.topics.is_empty());
    }

    #[test]
    fn pages_with_only_empty_outline_blocks_count_as_blank() {
        let bom_bullets = "-\u{FEFF}\u{FEFF}\u{FEFF}\u{FEFF}\n".repeat(3);
        let pages = [
            ("Nested empty bullets", "- \n  - \n    - \n"),
            ("Bare dashes", "-\n-\n  -\n"),
            ("Whitespace bullets", "-    \n\t- \t\n"),
            ("Empty headings", "# \n## \n"),
            (
                "Property-only blocks",
                "- collapsed:: true\n- id:: 11111111-1111-4111-8111-111111111111\n",
            ),
            (
                "Multiline property-only blocks",
                "-\n  id:: 22222222-2222-4222-8222-222222222222\n  collapsed:: true\n",
            ),
            ("BOM bullets A", bom_bullets.as_str()),
            ("BOM bullets B", bom_bullets.as_str()),
            ("Ignored query", "- 查询\n  tine.ignore-duplicates:: true\n\t- generated query content\n"),
            ("Real", "- a real page with enough content to index\n"),
        ];
        let blank_names = [
            "Nested empty bullets",
            "Bare dashes",
            "Whitespace bullets",
            "Empty headings",
            "Property-only blocks",
            "Multiline property-only blocks",
            "BOM bullets A",
            "BOM bullets B",
            "Ignored query",
        ];

        let index = build_index(&pages);
        for name in blank_names {
            let items = index.similar_to(name, MAX_NEAR, MAX_TOPIC);
            assert!(
                items.iter().all(|item| item.relation == "name"),
                "expected blank outline-only page {name:?} to have no content relation: {items:?}"
            );
        }
        assert!(similar_overview_wire(&index).clusters.is_empty());
        assert!(index.similar_to("Real", MAX_NEAR, MAX_TOPIC).is_empty());

        // Turning the option off must classify all of them as blank exact duplicates,
        // not let only the BOM bullets silently fall out of the blank group.
        let counted = build_index_with(&pages, false);
        let overview = similar_overview_wire(&counted);
        assert_eq!(overview.clusters.len(), 1, "{overview:?}");
        assert_eq!(overview.clusters[0].relation, "exact");
        let mut cluster: Vec<&str> = overview.clusters[0]
            .pages
            .iter()
            .map(|page| page.name.as_str())
            .collect();
        cluster.sort_unstable();
        let mut expected = blank_names.to_vec();
        expected.sort_unstable();
        assert_eq!(cluster, expected);
    }

    #[test]
    fn empty_outline_blocks_do_not_change_duplicate_identity() {
        let with_blanks = "- \n  - \u{FEFF}\u{FEFF}\u{FEFF}\n- shared content for two pages that should match exactly\n-\n";
        let without = "- shared content for two pages that should match exactly\n";
        let index = build_index(&[("With blanks", with_blanks), ("Without", without)]);
        let items = index.similar_to("With blanks", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].name, "Without");
        assert_eq!(items[0].relation, "exact");
    }

    #[test]
    fn identical_content_matches_regardless_of_name_case() {
        let index = build_index(&[
            ("Daily Log 2026", "- planned the release and verified the sync run\n- noted follow ups for tomorrow\n"),
            ("Daily Log 2026 copy", "- planned the release and verified the sync run\n- noted follow ups for tomorrow\n"),
        ]);
        let items = index.similar_to("daily log 2026", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].relation, "exact");
    }

    #[test]
    fn overview_groups_duplicates_and_lists_topic_pairs_separately() {
        let base: String = (0..10)
            .map(|i| format!("- section {i} explains the workflow step {i} in detail\n"))
            .collect();
        let copy = base.to_uppercase();
        let changed = base.replace(
            "- section 7 explains the workflow step 7 in detail",
            "- section 7 now points at a completely different procedure",
        );
        let index = build_index(&[
            ("Origin", &base),
            ("Copy", &copy),
            ("Close", &changed),
            (
                "Ownership",
                "- Rust ownership and borrowing keep memory safety\n- Lifetimes prevent dangling references in safe code\n",
            ),
            (
                "Borrowing",
                "- Memory safety in Rust depends on ownership rules\n- Borrowing and lifetimes stop dangling references\n",
            ),
            (
                "Soup",
                "- tomato soup needs onions garlic and basil\n- simmer gently until the vegetables soften\n",
            ),
        ]);
        let overview = similar_overview_wire(&index);
        assert_eq!(overview.clusters.len(), 1);
        assert_eq!(overview.clusters[0].relation, "near");
        assert!(overview.clusters[0].score >= 0.8 && overview.clusters[0].score < 1.0);
        let names: Vec<&str> = overview.clusters[0].pages.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["Close", "Copy", "Origin"]);
        assert!(overview.topics.iter().any(|pair| {
            (pair.a.name == "Borrowing" && pair.b.name == "Ownership")
                || (pair.a.name == "Ownership" && pair.b.name == "Borrowing")
        }));
        assert!(overview.topics.iter().all(|pair| pair.a.name != "Soup" && pair.b.name != "Soup"));
    }

    #[test]
    fn overview_near_cluster_reports_average_similarity_and_caps_work() {
        let base: String = (0..10)
            .map(|i| format!("- section {i} explains the workflow step {i} in detail\n"))
            .collect();
        let changed = base.replace(
            "- section 7 explains the workflow step 7 in detail",
            "- section 7 now points at a completely different procedure",
        );
        let index = build_index(&[("Origin", &base), ("Close", &changed)]);
        let overview = index.overview(10, 10);
        assert_eq!(overview.clusters.len(), 1);
        assert_eq!(overview.clusters[0].relation, "near");
        assert!(overview.clusters[0].score >= 0.8 && overview.clusters[0].score < 1.0);
        assert_eq!(overview.more_clusters, 0);
        let capped = index.overview(0, 0);
        assert!(capped.clusters.is_empty());
        assert_eq!(capped.more_clusters, 1);
        let expanded = similar_overview_wire_with_caps(&index, Some(100), Some(100));
        assert_eq!(expanded.clusters.len(), 1);
        assert_eq!(expanded.more_clusters, 0);
        let clamped = similar_overview_wire_with_caps(&index, Some(usize::MAX), Some(0));
        assert_eq!(clamped.clusters.len(), 1);
        assert_eq!(clamped.more_topics, 0);
    }

    fn graph_of(pages: &[(&str, &str)]) -> WholeGraph {
        let files: Vec<(String, Vec<u8>)> = pages
            .iter()
            .map(|(name, body)| (format!("pages/{name}.md"), body.as_bytes().to_vec()))
            .collect();
        WholeGraph::from_files(files, Vec::new(), true).unwrap().0
    }

    fn shared_run_page() -> String {
        [
            "- Release checklist first step verifies workspace sync",
            "- Release checklist second step validates file hashes",
            "- Release checklist third step confirms clean shutdown",
        ]
        .join("\n")
    }

    fn unrelated_blocks(topic: &str) -> String {
        unrelated_blocks_with(topic, 24)
    }

    fn unrelated_blocks_with(topic: &str, count: usize) -> String {
        (0..count)
            .map(|i| format!("- {topic} segment {i} covers distinct material number {i}"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn consecutive_identical_blocks_are_detected_as_near_duplicates() {
        let origin = format!("{}\n{}", shared_run_page(), unrelated_blocks_with("alpha", 3));
        let copy = format!("{}\n{}", shared_run_page(), unrelated_blocks_with("zebra", 3));
        let index = build_index(&[("Origin", &origin), ("Copy", &copy)]);
        let items = index.similar_to("Origin", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].name, "Copy");
        assert_eq!(items[0].relation, "near");
        assert!(items[0].score >= NEAR_THRESHOLD, "{items:?}");
        let overview = similar_overview_wire(&index);
        assert_eq!(overview.clusters.len(), 1, "{overview:?}");
        assert_eq!(overview.clusters[0].pages.len(), 2);
    }

    #[test]
    fn repeated_single_shared_block_can_form_a_contiguous_run() {
        let repeated = "- repeated shared checklist verifies workspace sync and file hashes across every device";
        let origin = format!(
            "{repeated}\n{repeated}\n{}",
            unrelated_blocks_with("alpha", 2)
        );
        let copy = format!(
            "{repeated}\n{repeated}\n{}",
            unrelated_blocks_with("zebra", 2)
        );
        let index = build_index(&[("Origin", &origin), ("Copy", &copy)]);
        let items = index.similar_to("Origin", MAX_NEAR, MAX_TOPIC);
        assert_eq!(items.len(), 1, "{items:?}");
        assert_eq!(items[0].name, "Copy");
        assert_eq!(items[0].relation, "near");
    }

    #[test]
    fn tiny_shared_checklist_does_not_make_mostly_different_pages_near_duplicates() {
        // The shared run is ~1.6% of each page: shared boilerplate/summary list
        // must require enough coverage before the contiguous-block rule fires.
        let origin = format!("{}\n{}", shared_run_page(), unrelated_blocks_with("alpha", 160));
        let copy = format!("{}\n{}", shared_run_page(), unrelated_blocks_with("zebra", 160));
        let index = build_index(&[("Rerank notes", &origin), ("Zhi Zhang智库", &copy)]);
        let items = index.similar_to("Rerank notes", MAX_NEAR, MAX_TOPIC);
        assert!(
            items.iter().all(|item| item.relation != "near"),
            "a tiny shared run must not trigger near duplicate: {items:?}"
        );
        let overview = similar_overview_wire(&index);
        assert!(overview.clusters.is_empty(), "{overview:?}");
    }

    #[test]
    fn shared_run_covering_the_short_page_but_tiny_in_the_long_page_is_not_near() {
        // Reproduces the outline-vs-detail shape: the shared run is ~20%+ of
        // the short checklist page but ~1.5% of a long page containing a large
        // code block plus the same checklist, so the pair is not a near duplicate.
        let shared = shared_run_page();
        let short = format!("{}\n{}", shared, unrelated_blocks_with("short", 8));
        let long = format!(
            "- code sample\n```python\n{}\n```\n{}",
            (0..240)
                .map(|i| format!("line_{i} = compute_value({i}, 'unrelated-code-marker')"))
                .collect::<Vec<_>>()
                .join("\n"),
            shared,
        );
        let index = build_index(&[("Rerank notes", &long), ("Summary 2", &short)]);
        let items = index.similar_to("Rerank notes", MAX_NEAR, MAX_TOPIC);
        assert!(
            items.iter().all(|item| item.relation != "near"),
            "a run tiny relative to the longer page must not trigger near duplicate: {items:?}"
        );
        let overview = similar_overview_wire(&index);
        assert!(overview.clusters.is_empty(), "{overview:?}");
    }

    #[test]
    fn reordered_blocks_without_a_consecutive_run_are_not_near_duplicates() {
        let shared_page = shared_run_page();
        let shared: Vec<String> = shared_page
            .lines()
            .map(|line| line.trim_start_matches("- ").to_owned())
            .collect();
        let a = format!(
            "- {}\n{}\n- {}\n{}\n- {}",
            shared[0],
            unrelated_blocks("alpha"),
            shared[1],
            unrelated_blocks("zebra"),
            shared[2],
        );
        let b = format!(
            "- {}\n{}\n- {}\n{}\n- {}",
            shared[2],
            unrelated_blocks("quartz"),
            shared[0],
            unrelated_blocks("willow"),
            shared[1],
        );
        let index = build_index(&[("Alpha", &a), ("Beta", &b)]);
        let items = index.similar_to("Alpha", MAX_NEAR, MAX_TOPIC);
        assert!(
            items.iter().all(|item| item.relation == "topic"),
            "reordered single blocks must not count as a consecutive duplicate: {items:?}"
        );
    }

    #[test]
    fn pasted_block_sequence_finds_contiguous_matches_in_other_pages() {
        let origin = format!("{}\n{}", shared_run_page(), unrelated_blocks("alpha"));
        let other = unrelated_blocks("zebra");
        let graph = graph_of(&[("Origin", &origin), ("Other", &other), ("Scratch", "- temporary note")]);
        let pasted: Vec<String> = shared_run_page()
            .lines()
            .map(|line| line.trim_start_matches("- ").to_owned())
            .collect();
        let matches = block_sequence_matches(&graph, &pasted, Some("Scratch"));
        assert_eq!(matches.len(), 1, "{matches:?}");
        assert_eq!(matches[0].name, "Origin");
        assert_eq!(matches[0].matched_blocks, 3);
        assert_eq!(matches[0].matched_chars, 155);
        assert_eq!(matches[0].score, 1.0);

        // The edited page is excluded; reordered blocks (no run >= 2) match nothing.
        assert!(block_sequence_matches(&graph, &pasted, Some("Origin")).is_empty());
        let reordered: Vec<String> = vec![pasted[2].clone(), pasted[1].clone(), pasted[0].clone()];
        assert!(block_sequence_matches(&graph, &reordered, Some("Scratch")).is_empty());
        // A lone shared block is not a consecutive sequence.
        assert!(block_sequence_matches(&graph, &pasted[..1], Some("Scratch")).is_empty());
    }

    #[test]
    fn pasted_block_normalization_strips_markers_and_properties() {
        assert_eq!(
            normalize_pasted_block("## Release   checklist\nlogseq.order-list-type:: number\nid:: 123"),
            "release checklist"
        );
        assert_eq!(
            normalize_pasted_block("- 1. First step with enough text"),
            "1. first step with enough text"
        );
        assert_eq!(normalize_pasted_block("- \u{FEFF}"), "");
        assert_eq!(
            normalize_pasted_block("-\n  id:: 123\n  collapsed:: true"),
            ""
        );
        assert_eq!(normalize_pasted_block("# \u{FEFF}"), "");
        assert_eq!(normalize_pasted_block("1. \u{FEFF}"), "");
    }

    #[test]
    fn persisted_similarity_cache_reuses_unchanged_pages_and_overview() {
        let alpha = format!("{}\n{}", shared_run_page(), unrelated_blocks("alpha"));
        let beta = format!("{}\n{}", shared_run_page(), unrelated_blocks("beta"));
        let gamma = unrelated_blocks("gamma");
        let graph = graph_of(&[("Alpha", &alpha), ("Beta", &beta), ("Gamma", &gamma)]);
        let index = SimilarIndex::build(&graph);
        assert_eq!(index.cache_rebuilt_pages(), 3);
        assert_eq!(index.cache_reused_pages(), 0);
        let pages_before = similar_pages_wire(&index, "Alpha");
        let overview_before = similar_overview_wire(&index);
        assert!(index.overview_cached());
        let bytes = index.encode_cache(true).unwrap();
        assert!(!bytes.is_empty());

        let decoded = decode_similar_index_cache(&bytes).unwrap();
        assert!(decoded
            .entries
            .iter()
            .filter_map(|entry| entry.page.as_ref())
            .all(|page| page.weights.len() == page.terms.len()));
        let restored = SimilarIndex::build_with_cache(&graph, true, Some(decoded));
        assert!(restored.cache_loaded());
        assert_eq!(restored.cache_reused_pages(), 3);
        assert_eq!(restored.cache_rebuilt_pages(), 0);
        assert!(restored.overview_cached());
        assert_eq!(similar_pages_wire(&restored, "Alpha"), pages_before);
        assert_eq!(similar_overview_wire(&restored), overview_before);

        // A different blank policy must not read entries from the other cache.
        let decoded = decode_similar_index_cache(&bytes).unwrap();
        let counted = SimilarIndex::build_with_cache(&graph, false, Some(decoded));
        assert_eq!(counted.cache_reused_pages(), 0);

        // Editing one page and adding another rebuilds only those two pages;
        // unchanged pages keep their cached profiles while TF-IDF is recomputed.
        let edited = format!("{}\n{}", shared_run_page(), unrelated_blocks("alpha edited"));
        let delta = unrelated_blocks("delta");
        let graph2 = graph_of(&[
            ("Alpha", &edited),
            ("Beta", &beta),
            ("Gamma", &gamma),
            ("Delta", &delta),
        ]);
        let decoded = decode_similar_index_cache(&bytes).unwrap();
        let incremental = SimilarIndex::build_with_cache(&graph2, true, Some(decoded));
        assert!(!incremental.cache_loaded());
        assert_eq!(incremental.cache_reused_pages(), 2);
        assert_eq!(incremental.cache_rebuilt_pages(), 2);
        assert!(!incremental.overview_cached());
        let fresh = SimilarIndex::build(&graph2);
        assert_eq!(
            similar_overview_wire(&incremental),
            similar_overview_wire(&fresh)
        );
        assert_eq!(
            similar_pages_wire(&incremental, "Alpha"),
            similar_pages_wire(&fresh, "Alpha")
        );
    }

    #[test]
    fn in_memory_cache_transfer_reuses_profiles_and_overview() {
        let graph = graph_of(&[
            ("Alpha", &unrelated_blocks("alpha")),
            ("Beta", &unrelated_blocks("beta")),
        ]);
        let index = SimilarIndex::build(&graph);
        let pages_before = similar_pages_wire(&index, "Alpha");
        let overview_before = similar_overview_wire(&index);
        assert!(index.overview_cached());
        let transferred = SimilarIndex::build_with_cache(&graph, true, Some(index.into_cache(true)));
        assert!(transferred.cache_loaded());
        assert_eq!(transferred.cache_reused_pages(), 2);
        assert!(transferred.overview_cached());
        assert_eq!(similar_pages_wire(&transferred, "Alpha"), pages_before);
        assert_eq!(similar_overview_wire(&transferred), overview_before);
    }

    #[test]
    fn corrupt_or_outdated_similarity_cache_is_rejected() {
        let graph = graph_of(&[("Alpha", &unrelated_blocks("alpha"))]);
        let index = SimilarIndex::build(&graph);
        let bytes = index.encode_cache(true).unwrap();
        assert!(decode_similar_index_cache(b"").is_none());
        assert!(decode_similar_index_cache(b"not json").is_none());

        let mut value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        value["version"] = serde_json::json!(0);
        let outdated = serde_json::to_vec(&value).unwrap();
        assert!(decode_similar_index_cache(&outdated).is_none());

        let mut value: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        value["entries"][0]["page"]["minhash"] = serde_json::json!([1, 2, 3]);
        let malformed = serde_json::to_vec(&value).unwrap();
        assert!(decode_similar_index_cache(&malformed).is_none());
    }
}