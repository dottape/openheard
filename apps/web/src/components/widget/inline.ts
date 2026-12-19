import { profile } from "@openheard/db/community";
import type { FeedbackView, WidgetTab } from "./context";

const languages = { en: 0, it: 1, fr: 2, es: 3 } as const;
export type WidgetLanguage = keyof typeof languages;

export function parseInline(s: Record<string, unknown>) {
  const inline = s.inline === 1 || s.inline === "1" || s.inline === true;
  const lang = inline && typeof s.lang === "string" && Object.hasOwn(languages, s.lang) ? s.lang as WidgetLanguage : "en";
  const id = typeof s.post === "number" || (typeof s.post === "string" && /^[1-9]\d*$/.test(s.post)) ? Number(s.post) : NaN;
  return { inline, lang, post: inline && Number.isSafeInteger(id) && id > 0 ? id : undefined };
}

export function expandUrl(inline: boolean, tab: WidgetTab, view: FeedbackView) {
  if (!inline) return "/";
  if (tab !== "feedback") return "/" + tab;
  return view.kind === "post" ? "/p/" + view.id : "/";
}

const labels = {
  feedback: ["Feedback", "Discussioni", "Discussions", "Debates"],
  roadmap: ["Roadmap", "Piano", "Plan", "Plan"],
  changelog: ["Changelog", "Novità", "Nouveautés", "Noticias"],
  expand: ["Open in a new tab", "Apri in una nuova scheda", "Ouvrir dans un nouvel onglet", "Abrir en otra pestaña"],
  sections: ["Sections", "Sezioni", "Rubriques", "Secciones"],
  signOut: ["Sign out", "Esci", "Déconnexion", "Salir"],
  signIn: ["Sign in to", "Accedi a", "Connexion à", "Accede a"],
  wait: ["Finish in the new window", "Completa l’accesso nella nuova finestra", "Terminez dans la nouvelle fenêtre", "Termina en la ventana nueva"],
  finish: ["This panel updates when you sign in.", "Il pannello si aggiorna dopo l’accesso.", "Ce panneau se met à jour après la connexion.", "Este panel se actualiza al iniciar sesión."],
  blocked: ["Window blocked or closed? Try again.", "Finestra bloccata o chiusa? Riprova.", "Fenêtre bloquée ou fermée ? Réessayez.", "¿Ventana bloqueada o cerrada? Vuelve a intentarlo."],
  auth: profile.authProviders.includes("community")
    ? [`To vote or post, sign in with ${profile.products[0].name} in a separate window.`, `Per votare o scrivere, accedi con ${profile.products[0].name} in una finestra separata.`, `Pour voter ou publier, connectez-vous à ${profile.products[0].name} dans une fenêtre séparée.`, `Para votar o publicar, accede con ${profile.products[0].name} en otra ventana.`]
    : ["Sign in using a separate window to vote or post.", "Per votare o scrivere, accedi in una finestra separata.", "Pour voter ou publier, connectez-vous dans une fenêtre séparée.", "Para votar o publicar, inicia sesión en otra ventana."],
  reopen: ["Reopen window", "Riapri la finestra", "Rouvrir la fenêtre", "Reabrir ventana"],
  continue: ["Continue", "Continua", "Continuer", "Continuar"],
  cancel: ["Not now", "Non ora", "Plus tard", "Ahora no"],
  back: ["Back to ideas", "Tutte le idee", "Toutes les idées", "Todas las ideas"],
  open: ["Open on the board", "Apri nella community", "Ouvrir sur le forum", "Abrir en la comunidad"],
  hidden: ["This idea is not public yet.", "Questa idea non è ancora pubblica.", "Cette idée n’est pas encore publique.", "Esta idea aún no es pública."],
  comment: ["comment", "commento", "commentaire", "comentario"],
  comments: ["comments", "commenti", "commentaires", "comentarios"],
  empty: ["No comments yet.", "Nessun commento per ora.", "Aucun commentaire pour le moment.", "Aún no hay comentarios."],
  login: ["Sign in to comment", "Accedi per commentare", "Se connecter pour commenter", "Accede para comentar"],
  write: ["Write a public comment", "Scrivi un commento pubblico", "Écrire un commentaire public", "Escribe un comentario público"],
  submit: ["Post comment", "Pubblica commento", "Publier le commentaire", "Publicar comentario"],
  failed: ["Could not post your comment. Please try again.", "Commento non pubblicato. Riprova.", "Commentaire non publié. Réessayez.", "No se pudo publicar el comentario. Inténtalo otra vez."],
  error: ["Could not load this", "Impossibile caricare i dati", "Chargement impossible", "No se pudo cargar"],
  retry: ["Try again", "Riprova", "Réessayer", "Reintentar"],
  search: ["Search ideas", "Cerca idee", "Rechercher", "Buscar ideas"],
  idea: ["Post idea", "Proponi", "Proposer", "Proponer"],
  noResults: ["Nothing matches", "Nessun risultato", "Aucun résultat", "Sin resultados"],
  noIdeas: ["No ideas yet", "Ancora nessuna idea", "Aucune idée pour le moment", "Aún no hay ideas"],
  create: ["Post it, and others can vote on it.", "Proponi un’idea da votare.", "Proposez une idée à soumettre au vote.", "Propón una idea para que otros voten."],
  first: ["Be the first to say what would make this better.", "Suggerisci il primo miglioramento.", "Proposez la première amélioration.", "Sugiere la primera mejora."],
  noPlan: ["Nothing planned yet. Post an idea and vote on the ones you want.", "Nessuna novità in programma. Proponi un’idea o vota quelle che preferisci.", "Rien de prévu. Proposez une idée ou votez.", "No hay novedades previstas. Propón una idea o vota."],
  noChanges: ["Nothing shipped yet", "Nessun rilascio", "Aucune publication", "Sin lanzamientos"],
  updates: ["Updates land here when the team releases something.", "Qui troverai le prossime novità.", "Les prochaines nouveautés apparaîtront ici.", "Aquí aparecerán las novedades."],
  title: ["Title", "Titolo", "Titre", "Título"],
  titleHint: ["What would make this better?", "Cosa miglioreresti?", "Que faudrait-il améliorer ?", "¿Qué mejorarías?"],
  details: ["Details", "Dettagli", "Détails", "Detalles"],
  detailsHint: ["What are you trying to do? Any workaround you use today?", "Cosa vuoi fare? Come lo fai oggi?", "Que voulez-vous faire ? Comment faites-vous aujourd’hui ?", "¿Qué quieres hacer? ¿Cómo lo haces ahora?"],
  short: ["Give it a title of a few words.", "Scrivi un titolo più lungo.", "Choisissez un titre plus long.", "Escribe un título más largo."],
  posting: ["Posting…", "Pubblicazione…", "Publication…", "Publicando…"],
  author: ["Posting as", "Scrivi come", "Publication en tant que", "Publicas como"],
  sent: ["Idea sent", "Idea inviata", "Idée envoyée", "Idea enviada"],
  posted: ["Idea posted", "Idea pubblicata", "Idée publiée", "Idea publicada"],
  pending: ["The team reviews new ideas before they show up on the board.", "Il team esamina le idee prima di pubblicarle.", "L’équipe examine les idées avant publication.", "El equipo revisa las ideas antes de publicarlas."],
  voted: ["Your vote is already on it. Others can find it and add theirs.", "Hai già votato. Ora possono farlo anche gli altri.", "Votre vote est enregistré. Les autres peuvent voter aussi.", "Tu voto ya está registrado. Los demás también pueden votar."],
  view: ["View post", "Apri proposta", "Voir la proposition", "Ver propuesta"],
} as const;

export const widgetText = (lang: WidgetLanguage) => (key: keyof typeof labels) => labels[key][languages[lang]];
