// What buyers read in the shop's language: the request email and the review page. The merchant's admin page stays
// in English. A language the app doesn't have falls back to English.
export const LANGUAGES = ['en', 'fr', 'de', 'es'] as const
export type Language = (typeof LANGUAGES)[number]

/** The shop's language code (`fr`, `fr-CA`, `FR`) as one the app has; English otherwise */
export const pickLanguage = (code: string | null | undefined): Language => {
  const base = code?.trim().toLowerCase().split(/[-_]/)[0]
  return LANGUAGES.find((l) => l === base) ?? 'en'
}

export type Texts = {
  // The email; {product}, {shop} and {from} are filled in
  emailSubject: string
  emailThanks: string // "Thanks for your order{from}."
  emailFrom: string // " from {shop}"
  emailAsk: string
  emailLink: string
  ourShop: string
  // The review page
  pageTitle: string // "Review {product}"
  heading: string
  sub: string
  yourRating: string
  ratings: [string, string, string, string, string] // 5 to 1 stars
  stars: (n: number, label: string) => string
  headline: string
  headlinePlaceholder: string
  yourReview: string
  reviewPlaceholder: string
  yourName: string
  send: string
  chooseRating: string
  writeSomething: string
  thanksTitle: string
  thanksMessage: string
  invalidTitle: string
  invalidMessage: string
}

const en: Texts = {
  emailSubject: 'How was your {product}?',
  emailThanks: 'Thanks for your order{from}.',
  emailFrom: ' from {shop}',
  emailAsk: 'Would you leave a quick review of {product}? It helps other shoppers.',
  emailLink: 'Write a review',
  ourShop: 'our shop',
  pageTitle: 'Review {product}',
  heading: 'How was {product}?',
  sub: 'Your review helps other shoppers decide.',
  yourRating: 'Your rating',
  ratings: ['Great', 'Good', 'Okay', 'Poor', 'Bad'],
  stars: (n, label) => `${n} ${n === 1 ? 'star' : 'stars'}: ${label}`,
  headline: 'Headline (optional)',
  headlinePlaceholder: 'Sum it up in a few words',
  yourReview: 'Your review',
  reviewPlaceholder: 'What did you like or dislike?',
  yourName: 'Your name (optional)',
  send: 'Send review',
  chooseRating: 'Choose a rating from 1 to 5',
  writeSomething: 'Write a few words about the product',
  thanksTitle: 'Thank you',
  thanksMessage: 'Your review was sent. The shop will publish it after a quick look.',
  invalidTitle: 'Link not valid',
  invalidMessage: 'This review link is not valid, or you already used it.',
}

const fr: Texts = {
  emailSubject: 'Que pensez-vous de votre {product} ?',
  emailThanks: 'Merci pour votre commande{from}.',
  emailFrom: ' chez {shop}',
  emailAsk: 'Pourriez-vous laisser un petit avis sur {product} ? Cela aide les autres acheteurs.',
  emailLink: 'Donner mon avis',
  ourShop: 'notre boutique',
  pageTitle: 'Avis sur {product}',
  heading: 'Que pensez-vous de {product} ?',
  sub: 'Votre avis aide les autres acheteurs à choisir.',
  yourRating: 'Votre note',
  ratings: ['Excellent', 'Bien', 'Moyen', 'Décevant', 'Mauvais'],
  stars: (n, label) => `${n} ${n === 1 ? 'étoile' : 'étoiles'} : ${label}`,
  headline: 'Titre (facultatif)',
  headlinePlaceholder: 'Résumez en quelques mots',
  yourReview: 'Votre avis',
  reviewPlaceholder: "Qu'avez-vous aimé ou moins aimé ?",
  yourName: 'Votre nom (facultatif)',
  send: "Envoyer l'avis",
  chooseRating: 'Choisissez une note de 1 à 5',
  writeSomething: 'Écrivez quelques mots sur le produit',
  thanksTitle: 'Merci',
  thanksMessage: 'Votre avis a été envoyé. La boutique le publiera après un rapide examen.',
  invalidTitle: 'Lien non valide',
  invalidMessage: "Ce lien d'avis n'est pas valide, ou vous l'avez déjà utilisé.",
}

const de: Texts = {
  emailSubject: 'Wie gefällt Ihnen {product}?',
  emailThanks: 'Vielen Dank für Ihre Bestellung{from}.',
  emailFrom: ' bei {shop}',
  emailAsk: 'Würden Sie {product} kurz bewerten? Das hilft anderen Käufern.',
  emailLink: 'Bewertung schreiben',
  ourShop: 'unser Shop',
  pageTitle: '{product} bewerten',
  heading: 'Wie gefällt Ihnen {product}?',
  sub: 'Ihre Bewertung hilft anderen Käufern bei der Entscheidung.',
  yourRating: 'Ihre Bewertung',
  ratings: ['Sehr gut', 'Gut', 'Okay', 'Schwach', 'Schlecht'],
  stars: (n, label) => `${n} ${n === 1 ? 'Stern' : 'Sterne'}: ${label}`,
  headline: 'Überschrift (optional)',
  headlinePlaceholder: 'Fassen Sie es in wenigen Worten zusammen',
  yourReview: 'Ihre Bewertung',
  reviewPlaceholder: 'Was hat Ihnen gefallen oder nicht gefallen?',
  yourName: 'Ihr Name (optional)',
  send: 'Bewertung senden',
  chooseRating: 'Wählen Sie eine Bewertung von 1 bis 5',
  writeSomething: 'Schreiben Sie ein paar Worte zum Produkt',
  thanksTitle: 'Vielen Dank',
  thanksMessage: 'Ihre Bewertung wurde gesendet. Der Shop veröffentlicht sie nach einer kurzen Prüfung.',
  invalidTitle: 'Link ungültig',
  invalidMessage: 'Dieser Bewertungslink ist ungültig oder wurde bereits verwendet.',
}

const es: Texts = {
  emailSubject: '¿Qué tal tu {product}?',
  emailThanks: 'Gracias por tu pedido{from}.',
  emailFrom: ' en {shop}',
  emailAsk: '¿Podrías dejar una breve reseña de {product}? Ayuda a otros compradores.',
  emailLink: 'Escribir una reseña',
  ourShop: 'nuestra tienda',
  pageTitle: 'Reseña de {product}',
  heading: '¿Qué tal {product}?',
  sub: 'Tu reseña ayuda a otros compradores a decidir.',
  yourRating: 'Tu valoración',
  ratings: ['Excelente', 'Bueno', 'Regular', 'Malo', 'Muy malo'],
  stars: (n, label) => `${n} ${n === 1 ? 'estrella' : 'estrellas'}: ${label}`,
  headline: 'Título (opcional)',
  headlinePlaceholder: 'Resúmelo en pocas palabras',
  yourReview: 'Tu reseña',
  reviewPlaceholder: '¿Qué te gustó o no te gustó?',
  yourName: 'Tu nombre (opcional)',
  send: 'Enviar reseña',
  chooseRating: 'Elige una valoración de 1 a 5',
  writeSomething: 'Escribe unas palabras sobre el producto',
  thanksTitle: 'Gracias',
  thanksMessage: 'Tu reseña se ha enviado. La tienda la publicará después de revisarla.',
  invalidTitle: 'Enlace no válido',
  invalidMessage: 'Este enlace de reseña no es válido o ya lo usaste.',
}

const ALL: Record<Language, Texts> = { en, fr, de, es }
export const textsFor = (language: Language | undefined): Texts => ALL[language ?? 'en']

/** `{name}` placeholders filled in, every occurrence */
export const fill = (text: string, values: Record<string, string>) =>
  Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), text)
