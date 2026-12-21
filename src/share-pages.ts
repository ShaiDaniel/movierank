// Small static pages, one per title (m/<key>.html), written by the build (vite.config.ts).
// Chat apps don't run the site's code, so these carry each title's link preview: poster,
// name and verdict. People opening one are sent straight to the title on the site.
import { SITE, VERDICT_BY_ID, tmdbImage } from './config';
import { averageScore } from './filters';
import { shareUrl } from './share-url';
import type { Movie, Rating, Ratings, Watchlist } from './types';

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const shorten = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`);

function sharePage(movie: Movie, rating: Rating | undefined, onWatchlist: boolean): string {
  const name = movie.year ? `${movie.title} (${movie.year})` : movie.title;
  const verdict = rating?.verdict ? VERDICT_BY_ID[rating.verdict].label : null;
  const title = verdict ? `${name}: ${verdict}` : onWatchlist ? `${name}: on ${SITE.owner}'s watchlist` : name;
  const avg = averageScore(rating);
  const facts = [
    avg !== null && `${SITE.owner}'s average ${avg.toFixed(1)}`,
    movie.imdbRating !== undefined && `IMDb ${movie.imdbRating.toFixed(1)}`,
  ].filter(Boolean);
  const description = [facts.join(' · '), rating?.note && `“${rating.note}”`, shorten(movie.overview ?? '', 200)]
    .filter(Boolean)
    .join(' — ');
  const image = tmdbImage(movie.poster ?? movie.backdrop, 'w500');
  const meta = (attr: 'property' | 'name', key: string, value: string) =>
    `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`;
  const target = `../?m=${movie.key}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="dark" />
<title>${escapeHtml(title)}</title>
${[
  meta('name', 'description', description),
  meta('property', 'og:type', movie.tv ? 'video.tv_show' : 'video.movie'),
  meta('property', 'og:site_name', SITE.title),
  meta('property', 'og:url', shareUrl(movie.key)),
  meta('property', 'og:title', title),
  meta('property', 'og:description', description),
  ...(image ? [meta('property', 'og:image', image), meta('property', 'og:image:alt', `${movie.title} poster`)] : []),
  meta('name', 'twitter:card', 'summary'),
].join('\n')}
<script>location.replace(${JSON.stringify(target)})</script>
</head>
<body><p><a href="${target}">${escapeHtml(name)} on ${SITE.title}</a></p></body>
</html>
`;
}

/** Every title's page, as [file name, html]. Catalogs earlier in the list win when a title is in several. */
export function sharePages(catalogs: Movie[][], ratings: Ratings, watchlist: Watchlist, watched: Set<string>): [string, string][] {
  const titles = new Map<string, Movie>();
  for (const m of catalogs.flat()) if (/^[\w-]+$/.test(m.key) && !titles.has(m.key)) titles.set(m.key, m);
  return [...titles.values()].map((m) => {
    const entry = watchlist[m.key];
    return [`m/${m.key}.html`, sharePage(m, ratings[m.key], Boolean(entry && !entry.removed && !watched.has(m.key)))];
  });
}

/**
 * GitHub Pages serves this for unknown addresses. A title added since the last deploy has no
 * page yet, so its link lands here and still opens the title (just without a preview).
 */
export const NOT_FOUND_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="color-scheme" content="dark" />
<title>${SITE.title}</title>
<script>
var m = location.pathname.match(/^(.*\\/)m\\/([\\w-]+?)(?:\\.html)?\\/?$/);
if (m) location.replace(m[1] + '?m=' + m[2]);
</script>
</head>
<body><p>Page not found. <a href="${SITE.url}">Go to ${SITE.title}</a></p></body>
</html>
`;
