// All data access goes through here. Edits are saved one of two ways:
//  - 'local':  the dev server (npm run dev) writes data/*.json on this PC;
//  - 'github': on the public site, when the owner is signed in with Google, edits are
//              committed straight to the GitHub repo (batched), which redeploys the site.
//              The GitHub token comes from Firestore, readable only by the owner.
import { buildDataFiles, FILES } from '../shared/data-files.mjs';
import { githubClient } from '../shared/github.mjs';
import { catalogEntry, DETAILS_QUERY, trim, trimShow, TV_DETAILS_QUERY } from '../shared/tmdb-core.mjs';
import { TMDB_PUBLIC_KEY } from './firebase-config';
import { searchTmdbPublic } from './suggestions';
import type { LoggedWatch, Movie, Play, Rating, Ratings, SearchResult, Watches, Watchlist, WatchlistEntry } from './types';

const BASE = import.meta.env.BASE_URL;

export type EditMode = 'local' | 'github' | null;
let mode: EditMode = import.meta.env.DEV ? 'local' : null;
let github: ReturnType<typeof githubClient> | null = null;

export const editMode = () => mode;

try {
  localStorage.removeItem('movierank:creds');
} catch {
  // Storage unavailable.
}

type Collection = 'ratings' | 'watchlist' | 'watchlist-movies' | 'watches' | 'logged-movies' | 'logged-shows';

/**
 * Files edited from the site. On the public site they're read straight from the repo, so a
 * saved rating shows up (after GitHub's ~5 minute cache) without redeploying the site; the
 * deploy workflow skips pushes that only touch these. The published copies are the fallback.
 */
const USER_DATA = new Set(['ratings', 'watchlist', 'watches', 'watchlist-movies', 'logged-movies', 'logged-shows']);
const REPO_RAW = 'https://raw.githubusercontent.com/ShaiDaniel/movierank/main/data';

async function getJson<T>(name: string): Promise<T> {
  if (!import.meta.env.DEV && USER_DATA.has(name)) {
    try {
      const res = await fetch(`${REPO_RAW}/${name}.json`, { cache: 'no-store' });
      if (res.ok) return await res.json();
    } catch {
      // Fall back to the published copy below.
    }
  }
  const res = await fetch(`${BASE}data/${name}.json`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Could not load ${name} (${res.status})`);
  return res.json();
}

export interface SiteData {
  /** Trakt history only; see mergeWatched for the full Watched list. */
  movies: Movie[];
  /** TV shows watched (data/shows.json). */
  shows: Movie[];
  ratings: Ratings;
  watchlistMovies: Movie[];
  watchlist: Watchlist;
  watches: Watches;
  loggedMovies: Movie[];
  /** TV shows added on the site, keyed like data/shows.json entries ("tv-<tmdb id>"). */
  loggedShows: Record<string, Movie>;
}

/** Everything the site shows. When editing on GitHub, user data comes from the repo head (the deploy may lag). */
export async function loadAll(): Promise<SiteData> {
  const fromRepo = async <T,>(name: keyof typeof PUBLIC_NAME, fallback: T): Promise<T> => {
    try {
      const text = await github!.readText(FILES[name]);
      return text ? JSON.parse(text) : fallback;
    } catch (e) {
      // E.g. an expired token: show the published data and say why saving won't work.
      console.error('Reading from GitHub failed', e);
      failure = "Couldn't read from GitHub — the saved token may have expired; you'll be asked for a new one.";
      notify();
      return getJson<T>(PUBLIC_NAME[name]);
    }
  };
  const load = <T,>(name: keyof typeof PUBLIC_NAME, fallback: T) =>
    mode === 'github' ? fromRepo<T>(name, fallback) : getJson<T>(PUBLIC_NAME[name]);
  const [movies, shows, ratings, watchlistMovies, watchlist, watches, loggedMovies, loggedShows] = await Promise.all([
    getJson<Movie[]>('movies'),
    getJson<Movie[]>('shows').catch(() => [] as Movie[]),
    load<Ratings>('ratings', {}),
    load<Movie[]>('watchlistMovies', []),
    load<Watchlist>('watchlist', {}),
    load<Watches>('watches', {}),
    load<Movie[]>('loggedMovies', []),
    load<Record<string, Movie>>('loggedShows', {}),
  ]);
  return {
    movies,
    shows,
    ratings: withUnsaved('ratings', ratings),
    watchlist: withUnsaved('watchlist', watchlist),
    watches: withUnsaved('watches', watches),
    watchlistMovies: withPendingMovies('watchlist-movies', watchlistMovies),
    loggedMovies: withPendingMovies('logged-movies', loggedMovies),
    loggedShows: withUnsaved('logged-shows', loggedShows),
  };
}

/** Repo file key → published file name (data/<name>.json). */
const PUBLIC_NAME = {
  ratings: 'ratings',
  watchlist: 'watchlist',
  watchlistMovies: 'watchlist-movies',
  watches: 'watches',
  loggedMovies: 'logged-movies',
  loggedShows: 'logged-shows',
} as const;

function withPendingMovies(collection: Collection, loaded: Movie[]): Movie[] {
  const pending = pendingOf<Movie>(collection).filter(([key, m]) => m && !loaded.some((x) => x.key === key));
  return [...loaded, ...pending.map(([, m]) => m as Movie)];
}

export function isEmptyRating(r: Rating | undefined) {
  return !r || (!r.verdict && !r.note?.trim() && !r.review?.trim() && !r.dateUncertain && !Object.keys(r.scores ?? {}).length);
}

// --- Owner editing (public site) ----------------------------------------------

export interface GithubCreds {
  github: string;
  repo: string;
  branch: string;
}

/** Turns on saving to GitHub; called when the owner signs in. */
export function enableGithubEditing(creds: GithubCreds) {
  github = githubClient({ token: creds.github, repo: creds.repo, branch: creds.branch });
  mode = 'github';
}

/** Back to read-only, e.g. when the owner signs out. */
export function disableGithubEditing() {
  github = null;
  if (mode === 'github') mode = null;
}

// --- Saving -----------------------------------------------------------------
// Every edit goes to localStorage first and stays there until the dev server (local)
// or GitHub (public site) confirms it, so nothing is lost if saving fails.

const UNSAVED_KEY = 'movierank:unsaved';
export type SaveStatus = { state: 'saved' | 'saving' | 'failed'; pending: number; message?: string };

/** Keyed "<collection>/<key>"; null means delete. */
const unsaved: Record<string, unknown> = readUnsaved();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<(s: SaveStatus) => void>();
let failure: string | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function readUnsaved(): Record<string, unknown> {
  try {
    const stored: Record<string, unknown> = JSON.parse(localStorage.getItem(UNSAVED_KEY) ?? '{}');
    // Entries saved before the watchlist existed have no collection prefix.
    return Object.fromEntries(Object.entries(stored).map(([k, v]) => [k.includes('/') ? k : `ratings/${k}`, v]));
  } catch {
    return {};
  }
}

function persistUnsaved() {
  try {
    localStorage.setItem(UNSAVED_KEY, JSON.stringify(unsaved));
  } catch {
    // Storage unavailable: the save is still attempted.
  }
}

function pendingOf<T>(collection: Collection): [string, T | null][] {
  return Object.entries(unsaved)
    .filter(([id]) => id.startsWith(`${collection}/`))
    .map(([id, value]) => [id.slice(collection.length + 1), value as T | null]);
}

/** Edits that were never confirmed win over what was loaded. */
function withUnsaved<T extends Record<string, unknown>>(collection: Collection, loaded: T): T {
  for (const [key, value] of pendingOf(collection)) {
    if (value) (loaded as Record<string, unknown>)[key] = value;
    else delete loaded[key];
  }
  if (Object.keys(unsaved).length) scheduleRetry();
  return loaded;
}

function status(): SaveStatus {
  const pending = Object.keys(unsaved).length;
  return { state: !pending ? 'saved' : failure ? 'failed' : 'saving', pending, message: failure ?? undefined };
}

function notify() {
  const s = status();
  listeners.forEach((l) => l(s));
}

export function onSaveStatus(listener: (s: SaveStatus) => void) {
  listeners.add(listener);
  listener(status());
  return () => void listeners.delete(listener);
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => (mode === 'github' ? flushGithub() : Object.keys(unsaved).forEach(flushLocal)), mode === 'github' ? 30000 : 5000);
}

/** Local mode: one request per entry to the dev server. */
async function flushLocal(id: string) {
  // Catalog entries are written by the dev server when fetched, so only user edits are sent.
  if (!(id in unsaved) || mode !== 'local' || /^(watchlist|logged)-movies\//.test(id)) return;
  const value = unsaved[id];
  try {
    const res = await fetch(`/__admin/${id.split('/').map(encodeURIComponent).join('/')}`, {
      method: value ? 'PUT' : 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: value ? JSON.stringify(value) : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    confirmSaved({ [id]: value });
  } catch (e) {
    console.error('Saving failed', id, e);
    failure = "The dev server isn't reachable.";
    scheduleRetry();
  }
  notify();
}

// GitHub mode: changes are batched into one commit, sent after a pause in editing (or right
// away when the tab is hidden or closed), so a rating session makes a few commits, not dozens.
const GITHUB_QUIET_MS = 45000;
let githubTimer: ReturnType<typeof setTimeout> | undefined;
let committing = false;

async function flushGithub() {
  if (mode !== 'github' || !github || committing) return;
  const snapshot = { ...unsaved };
  const ids = Object.keys(snapshot);
  if (!ids.length) return;
  const changes = {
    ratings: {} as Record<string, unknown>,
    watchlist: {} as Record<string, unknown>,
    watches: {} as Record<string, unknown>,
    watchlistMovies: [] as unknown[],
    loggedMovies: [] as unknown[],
    loggedShows: {} as Record<string, unknown>,
  };
  for (const [id, value] of Object.entries(snapshot)) {
    const [collection, key] = id.split('/');
    if (collection === 'ratings') changes.ratings[key] = value;
    else if (collection === 'watchlist') changes.watchlist[key] = value;
    else if (collection === 'watches') changes.watches[key] = value;
    else if (collection === 'watchlist-movies' && value) changes.watchlistMovies.push(value);
    else if (collection === 'logged-movies' && value) changes.loggedMovies.push(value);
    else if (collection === 'logged-shows') changes.loggedShows[key] = value;
  }
  committing = true;
  notify();
  try {
    await github.commitFiles((read: (path: string) => Promise<string | null>) => buildDataFiles(read, changes), `Edit from site: ${ids.length} change${ids.length === 1 ? '' : 's'}`);
    confirmSaved(snapshot);
  } catch (e) {
    console.error('Saving to GitHub failed', e);
    const code = (e as { status?: number }).status;
    failure =
      code === 401 || code === 403
        ? "GitHub refused the save — the saved token may have expired; you'll be asked for a new one."
        : "Couldn't save to GitHub (offline?). Retrying.";
    scheduleRetry();
  } finally {
    committing = false;
    notify();
    // Edits made while committing go in the next batch.
    if (Object.keys(unsaved).length && !failure) scheduleGithub();
  }
}

function scheduleGithub() {
  clearTimeout(githubTimer);
  githubTimer = setTimeout(flushGithub, GITHUB_QUIET_MS);
}

/** Sends pending GitHub edits now instead of waiting for the pause. */
export const saveNow = () => {
  clearTimeout(githubTimer);
  return flushGithub();
};

/** Clears confirmed entries, unless a newer edit was queued meanwhile. */
function confirmSaved(saved: Record<string, unknown>) {
  for (const [id, value] of Object.entries(saved)) if (unsaved[id] === value) delete unsaved[id];
  persistUnsaved();
  failure = null;
}

function save(collection: Collection, key: string, value: unknown) {
  const id = `${collection}/${key}`;
  unsaved[id] = value;
  persistUnsaved();
  notify();
  if (mode === 'github') return scheduleGithub();
  // Local: debounced per entry, so clicking through scores doesn't flood the dev server.
  clearTimeout(timers.get(id));
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      flushLocal(id);
    }, 400),
  );
}

export const saveRating = (key: string, rating: Rating | undefined) =>
  save('ratings', key, isEmptyRating(rating) ? null : rating);

export const saveWatchlistEntry = (key: string, entry: WatchlistEntry) => save('watchlist', key, entry);

export const saveWatch = (key: string, watch: LoggedWatch | null) => save('watches', key, watch?.plays.length ? watch : null);

// Try to get pending edits out before the tab closes (they're in localStorage regardless).
if (typeof window !== 'undefined') {
  window.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && saveNow());
}

// --- Adding to the watchlist ---------------------------------------------------

export async function searchTmdb(query: string): Promise<SearchResult[]> {
  if (mode === 'github') return searchTmdbPublic(query);
  const res = await fetch(`/__admin/tmdb/search?q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  return res.json();
}

/** Full details for a movie being added; also stores it in that list's catalog. */
export async function fetchMovieDetails(tmdbId: number, catalog: 'watchlist' | 'logged'): Promise<Movie> {
  if (mode === 'github') {
    const res = await fetch(`https://api.themoviedb.org/3/movie/${tmdbId}${DETAILS_QUERY}&api_key=${TMDB_PUBLIC_KEY}`);
    if (!res.ok) throw new Error(`Could not load movie details (${res.status})`);
    const details = trim(await res.json());
    const key = String(tmdbId);
    // The IMDb rating is filled in by the next `npm run sync`.
    const movie: Movie = catalogEntry({ key, title: key, year: null, ids: { tmdb: tmdbId, imdb: null } }, details);
    save(catalog === 'logged' ? 'logged-movies' : 'watchlist-movies', key, movie);
    return movie;
  }
  const res = await fetch(`/__admin/tmdb/movie/${tmdbId}?catalog=${catalog}`, { method: 'POST' });
  if (!res.ok) throw new Error(`Could not load movie details (${res.status})`);
  return res.json();
}

// --- TV shows added on the site -------------------------------------------------

export const saveLoggedShow = (key: string, show: Movie | null) => save('logged-shows', key, show);

/** A show as the site stores it: TMDB details, the dates watched, and no episode history. */
export async function fetchShowDetails(tmdbId: number, play: Play): Promise<Movie> {
  const res = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}${TV_DETAILS_QUERY}&api_key=${TMDB_PUBLIC_KEY}`);
  if (!res.ok) throw new Error(`Could not load show details (${res.status})`);
  const t = trimShow(await res.json());
  const key = `tv-${tmdbId}`;
  const entry = catalogEntry({ key, title: t.title, year: null, ids: { tmdb: tmdbId, imdb: null } }, t) as Movie;
  return {
    ...entry,
    kind: 'tv',
    logged: true,
    plays: [play],
    // Episodes aren't tracked for shows added here; progress is set on the show page.
    tv: { ...t.tv, seen: 0, perSeason: {} },
  };
}
