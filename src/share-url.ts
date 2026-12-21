import { SITE } from './config';

/** The public link to a title; its page (see share-pages.ts) has the preview chat apps show. */
export const shareUrl = (key: string) => `${SITE.url}m/${key}`;
