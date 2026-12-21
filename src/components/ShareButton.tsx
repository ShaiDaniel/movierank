import { useEffect, useState } from 'react';
import { track } from '../analytics';
import { shareUrl } from '../share-url';
import type { Movie } from '../types';

/** Shares a clean link to the title: the share menu on phones, copy to clipboard elsewhere. */
export function ShareButton({ movie }: { movie: Movie }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [movie.key]);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const share = async () => {
    const url = shareUrl(movie.key);
    track(`share/${movie.title} (${movie.year})`);
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try {
        await navigator.share({ title: movie.title, url });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return; // closed the share menu
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      prompt('Copy this link:', url);
    }
  };

  return (
    <button type="button" className="btn" onClick={share} title="Share a link to this page">
      {copied ? '✓ Link copied' : '🔗 Share'}
    </button>
  );
}
