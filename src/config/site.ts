export const SITE = {
  name: "SevenTenthsBlue Photography",
  title: "SevenTenthsBlue Photography — Portraits at Your Pace",
  description: "Relaxed, collaborative portrait photography. Plaid posing sessions for newcomers and experienced models, exploring casual, editorial and fine-art nude portraiture.",
  lang: "en",
  url:
    (typeof process !== 'undefined' && process.env.SITE_URL) ||
    'https://example.com',
  twitterHandle: '',
  socials: {},
} as const;

export type SiteConfig = typeof SITE;
