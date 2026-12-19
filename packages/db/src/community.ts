import type { CommunityProfile } from "./community-types";

export const profile: CommunityProfile = {
  "host": "community.atlas.example",
  "identityOrigin": "https://atlas.example",
  "identityQuery": "",
  "rfcCount": 12,
  "identityId": "community",
  "signInPath": "/sign-in/community",
  "statsUrl": "https://stats.atlas.example/?section=community",
  "analyticsPath": "/api/community/analytics",
  "products": [
    {
      "id": "atlas",
      "name": "Atlas",
      "domain": "atlas.example",
      "logoWidth": 86,
      "logoHeight": 86,
      "background": "#181a1b",
      "foreground": "#fbfbf8"
    },
    {
      "id": "beacon",
      "name": "Beacon",
      "domain": "beacon.example",
      "logoWidth": 145,
      "logoHeight": 23,
      "background": "#ff703d",
      "foreground": "#181a1b"
    }
  ],
  "authProviders": [
    "community"
  ],
  "categories": [
    {
      "id": "rfc",
      "name": "Specifications & RFCs",
      "kind": "rfc"
    },
    {
      "id": "ideas",
      "name": "Ideas"
    },
    {
      "id": "support",
      "name": "Questions & support"
    },
    {
      "id": "showcase",
      "name": "Showcase"
    },
    {
      "id": "developers",
      "name": "Developers"
    },
    {
      "id": "beacon",
      "name": "Beacon",
      "product": "beacon",
      "link": "https://beacon.example/"
    },
    {
      "id": "atlas",
      "name": "Atlas",
      "product": "atlas"
    }
  ]
};
