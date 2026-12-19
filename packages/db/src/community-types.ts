export type Product = {
  id: string;
  name: string;
  domain: string;
  senderLocalPart?: string;
  senderName?: string;
  newsletterDomain?: string;
  newsletterLocalPart?: string;
  logoWidth: number;
  logoHeight: number;
  background: string;
  foreground: string;
};

export type Category = {
  id: string;
  name: string;
  product?: string;
  link?: string;
  kind?: "rfc";
};

export type AuthProvider = "community" | "password" | "magic-link" | "google";

export type CommunityProfile = {
  host: string;
  identityOrigin: string;
  hostedLoginOrigin?: string;
  hostedOAuthClientId?: string;
  oauthOnly?: boolean;
  identityQuery: string;
  identityId: string;
  signInPath: string;
  statsUrl: string;
  analyticsPath: string;
  rfcCount: number;
  products: readonly [Product, ...Product[]];
  categories: readonly Category[];
  authProviders: readonly AuthProvider[];
};
