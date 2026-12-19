const copy = {
  en: {
    allow: "Connect", cancel: "Cancel", signedIn: "Signed in as", question: (name: string) => `Connect ${name}?`,
    permissions: (board: string) => `Allow this app to read your profile and the ${board} board, vote, comment and submit public or private feedback for seven days. Only approve a sign-in you started.`,
  },
  it: {
    allow: "Collega", cancel: "Annulla", signedIn: "Accesso come", question: (name: string) => `Collegare ${name}?`,
    permissions: (board: string) => `Per sette giorni questa app potrà leggere il tuo profilo e la bacheca ${board}, votare, commentare e inviare feedback pubblici o privati. Approva solo se hai avviato tu l’accesso.`,
  },
  fr: {
    allow: "Connecter", cancel: "Annuler", signedIn: "Compte utilisé", question: (name: string) => `Connecter ${name} ?`,
    permissions: (board: string) => `Pendant sept jours, cette application pourra consulter votre profil et le tableau ${board}, voter, commenter et envoyer des avis publics ou privés. Acceptez uniquement si vous avez demandé cette connexion.`,
  },
  es: {
    allow: "Conectar", cancel: "Cancelar", signedIn: "Sesión iniciada como", question: (name: string) => `¿Conectar ${name}?`,
    permissions: (board: string) => `Durante siete días, esta aplicación podrá leer tu perfil y el tablero ${board}, votar, comentar y enviar opiniones públicas o privadas. Acepta solo si has iniciado esta solicitud de acceso.`,
  },
};

export type ConsentLanguage = keyof typeof copy;

export function isConsentLanguage(value: string): value is ConsentLanguage {
  return Object.hasOwn(copy, value);
}

function preferredLanguage(header: string | null) {
  let language: ConsentLanguage = "en";
  let weight = 0;
  for (const entry of (header ?? "").toLowerCase().split(",")) {
    const [tag, quality = "1"] = entry.trim().split(/;\s*q=/);
    const lang = tag?.split("-")[0];
    const q = Number(quality);
    if (lang && q > weight && q <= 1 && isConsentLanguage(lang)) {
      language = lang;
      weight = q;
    }
  }
  return language;
}

export function consentCopy(request: Request, choice?: ConsentLanguage) {
  const language = choice ?? preferredLanguage(request.headers.get("accept-language"));
  return { language, ...copy[language] };
}
