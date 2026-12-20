import { useEffect, useRef, useState } from 'react';
import { tmdbImage } from '../config';
import { fetchShowDetails } from '../data';
import { searchTvPublic } from '../suggestions';
import type { Movie, Play, SearchResult } from '../types';
import { WatchDatePicker } from './WatchDatePicker';

interface Props {
  /** Keys ("tv-<tmdb id>") of shows already on the site. */
  known: Set<string>;
  onAdded: (show: Movie) => void;
  onOpen: (key: string) => void;
  onClose: () => void;
}

/** Search TMDB for a TV series and add it to the watched shows. */
export function AddShowDialog({ known, onAdded, onOpen, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [picked, setPicked] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setResults([]);
    const t = setTimeout(() => {
      searchTvPublic(q)
        .then((r) => {
          setResults(r);
          setError(null);
        })
        .catch((e) => setError(String(e.message ?? e)));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const add = async (play: Play) => {
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await fetchShowDetails(picked.tmdb, play));
    } catch (e) {
      setError(String((e as Error).message ?? e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal add-dialog" role="dialog" aria-modal="true" aria-label="Add a TV show" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          ×
        </button>
        <div className="modal-content">
          <h2>I watched a show…</h2>
          {picked ? (
            <>
              <div className="picked">
                {picked.poster && <img src={tmdbImage(picked.poster, 'w92')!} alt="" />}
                <strong>
                  {picked.title} {picked.year && <span className="muted">({picked.year})</span>}
                </strong>
              </div>
              <p className="muted small">
                Pick when you watched it (or finished it). You can set progress (finished, watching, dropped), your verdict and season
                notes on the show page next.
              </p>
              {busy ? (
                <p className="muted">Adding…</p>
              ) : (
                <WatchDatePicker
                  movie={{ releaseDate: null, year: picked.year ?? 1970 }}
                  confirmLabel="Add to Watched"
                  onConfirm={add}
                  onCancel={() => setPicked(null)}
                />
              )}
              {error && <p className="error">{error}</p>}
            </>
          ) : (
            <>
              <input ref={input} type="search" placeholder="Search for a TV series…" value={query} onChange={(e) => setQuery(e.target.value)} />
              {error && <p className="error">{error}</p>}
              <ul className="search-results">
                {results.map((r) => {
                  const key = `tv-${r.tmdb}`;
                  const poster = tmdbImage(r.poster, 'w92');
                  return (
                    <li key={r.tmdb}>
                      {poster ? <img src={poster} alt="" /> : <span className="no-photo small-poster" />}
                      <div className="search-text">
                        <strong>
                          {r.title} {r.year && <span className="muted">({r.year})</span>}
                        </strong>
                        <span className="muted small">{r.overview}</span>
                      </div>
                      {known.has(key) ? (
                        <button type="button" className="btn" onClick={() => onOpen(key)}>
                          Watched ✓
                        </button>
                      ) : (
                        <button type="button" className="btn primary" onClick={() => setPicked(r)}>
                          Watched it
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
