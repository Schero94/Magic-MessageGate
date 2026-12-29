/**
 * Starter templates: ready texts in the five admin languages, so a new
 * template starts with something to change instead of an empty form. Buttons
 * become reply buttons where the channel has them; on SMS the text asks for
 * a written answer instead.
 */
import { emptyTemplate, switchChannel, syncVariables } from './templates.mjs';

const EXAMPLES = {
  first_name: 'Anna',
  order_number: 'A-10423',
  tracking_url: 'https://shop.example/t/A-10423',
  date: '24.03.2027',
  time: '14:30',
  location: 'Main Street 1',
  invoice_number: 'R-2041',
  amount: '49,90 €',
  due_date: '31.03.2027',
  company: 'Example Shop',
};

/** Languages with starter texts. */
export const STARTER_LANGUAGES = ['en', 'de', 'fr', 'es', 'pt'];

const STARTERS = {
  order_shipped: {
    category: 'UTILITY',
    text: {
      en: 'Hello {{first_name}}, your order {{order_number}} is on its way. Track it here: {{tracking_url}} Thank you!',
      de: 'Hallo {{first_name}}, die Bestellung {{order_number}} ist unterwegs. Zur Sendungsverfolgung: {{tracking_url}} – vielen Dank!',
      fr: 'Bonjour {{first_name}}, la commande {{order_number}} est en route. Suivi du colis : {{tracking_url}} – merci !',
      es: 'Hola {{first_name}}, el pedido {{order_number}} está en camino. Seguimiento: {{tracking_url}} ¡Gracias!',
      pt: 'Olá {{first_name}}, a encomenda {{order_number}} está a caminho. Seguimento: {{tracking_url}} Obrigado!',
    },
  },
  appointment_reminder: {
    category: 'UTILITY',
    text: {
      en: 'Hello {{first_name}}, a reminder of your appointment on {{date}} at {{time}}, {{location}}. Does it still suit you?',
      de: 'Hallo {{first_name}}, zur Erinnerung: Termin am {{date}} um {{time}} Uhr, {{location}}. Bleibt es dabei?',
      fr: 'Bonjour {{first_name}}, rappel du rendez-vous le {{date}} à {{time}}, {{location}}. Est-ce toujours possible ?',
      es: 'Hola {{first_name}}, recordatorio de la cita el {{date}} a las {{time}}, {{location}}. ¿Sigue en pie?',
      pt: 'Olá {{first_name}}, lembrete da marcação em {{date}} às {{time}}, {{location}}. Mantém-se?',
    },
    buttons: {
      en: ['Confirm', 'Cancel'],
      de: ['Bestätigen', 'Absagen'],
      fr: ['Confirmer', 'Annuler'],
      es: ['Confirmar', 'Cancelar'],
      pt: ['Confirmar', 'Cancelar'],
    },
    payloads: ['confirm', 'cancel'],
    sms: {
      en: ' Reply YES or NO.',
      de: ' Bitte mit JA oder NEIN antworten.',
      fr: ' Répondre OUI ou NON.',
      es: ' Responder SÍ o NO.',
      pt: ' Responder SIM ou NÃO.',
    },
  },
  payment_reminder: {
    category: 'UTILITY',
    text: {
      en: 'Hello {{first_name}}, invoice {{invoice_number}} for {{amount}} is due on {{due_date}}. Already paid? Then please ignore this message.',
      de: 'Hallo {{first_name}}, die Rechnung {{invoice_number}} über {{amount}} ist am {{due_date}} fällig. Schon bezahlt? Dann ist nichts weiter zu tun.',
      fr: 'Bonjour {{first_name}}, la facture {{invoice_number}} de {{amount}} arrive à échéance le {{due_date}}. Déjà réglée ? Alors il n’y a rien à faire.',
      es: 'Hola {{first_name}}, la factura {{invoice_number}} de {{amount}} vence el {{due_date}}. ¿Ya está pagada? Entonces no hay que hacer nada.',
      pt: 'Olá {{first_name}}, a fatura {{invoice_number}} de {{amount}} vence em {{due_date}}. Já foi paga? Então não é preciso fazer nada.',
    },
  },
  pickup_ready: {
    category: 'UTILITY',
    text: {
      en: 'Hello {{first_name}}, order {{order_number}} is ready for pickup at {{location}} until {{date}}. See you soon!',
      de: 'Hallo {{first_name}}, die Bestellung {{order_number}} liegt bis {{date}} zur Abholung bereit: {{location}}. Bis bald!',
      fr: 'Bonjour {{first_name}}, la commande {{order_number}} est à retirer jusqu’au {{date}} : {{location}}. À bientôt !',
      es: 'Hola {{first_name}}, el pedido {{order_number}} se puede recoger hasta el {{date}} en {{location}}. ¡Hasta pronto!',
      pt: 'Olá {{first_name}}, a encomenda {{order_number}} pode ser levantada até {{date}} em {{location}}. Até breve!',
    },
  },
  feedback_request: {
    category: 'MARKETING',
    text: {
      en: 'Hello {{first_name}}, thank you for choosing {{company}}. How was it?',
      de: 'Hallo {{first_name}}, vielen Dank für den Einkauf bei {{company}}. Wie war es?',
      fr: 'Bonjour {{first_name}}, merci pour l’achat chez {{company}}. Comment était-ce ?',
      es: 'Hola {{first_name}}, gracias por comprar en {{company}}. ¿Qué tal ha ido?',
      pt: 'Olá {{first_name}}, obrigado pela compra na {{company}}. Como correu?',
    },
    buttons: {
      en: ['Good', 'Not good'],
      de: ['Gut', 'Nicht gut'],
      fr: ['Bien', 'Pas bien'],
      es: ['Bien', 'Mal'],
      pt: ['Bem', 'Mal'],
    },
    payloads: ['good', 'bad'],
    sms: {
      en: ' Reply with a number from 1 (bad) to 5 (great).',
      de: ' Antwort bitte mit einer Zahl von 1 (schlecht) bis 5 (super).',
      fr: ' Répondre avec un chiffre de 1 (mauvais) à 5 (excellent).',
      es: ' Responder con un número del 1 (mal) al 5 (genial).',
      pt: ' Responder com um número de 1 (mau) a 5 (ótimo).',
    },
  },
};

export const STARTER_KEYS = Object.keys(STARTERS);

/**
 * Language of the starter text for an admin language.
 *
 * @param {string} locale - Admin language, e.g. `de` or `pt-BR`.
 * @returns {string} One of `STARTER_LANGUAGES`.
 */
export function starterLanguage(locale) {
  const short = String(locale || '').slice(0, 2);
  return STARTER_LANGUAGES.includes(short) ? short : 'en';
}

/**
 * Plain text of a starter, for its card.
 *
 * @param {string} key - Starter key.
 * @param {string} language - Text language.
 * @returns {string} Text.
 */
export const starterText = (key, language) => STARTERS[key].text[language];

/**
 * Draft from a starter in the shape of a channel.
 *
 * @param {string} key - Starter key.
 * @param {{ name: string, language: string, channel: string }} options - Name, text language, channel.
 * @returns {object} Draft.
 */
export function starterDraft(key, { name, language, channel }) {
  const starter = STARTERS[key];
  const text = starter.text[language] + (channel === 'sms' ? starter.sms?.[language] || '' : '');
  const draft = {
    ...emptyTemplate('whatsapp', language),
    name,
    key,
    category: starter.category,
    content: {
      body: text,
      ...(starter.buttons
        ? {
            buttons: starter.buttons[language].map((label, i) => ({
              type: 'QUICK_REPLY',
              text: label,
              payload: starter.payloads[i],
            })),
          }
        : {}),
    },
    variables: Object.entries(EXAMPLES).map(([variable, example]) => ({
      name: variable,
      example,
      required: true,
      maxLength: 256,
    })),
  };
  return switchChannel({ ...draft, variables: syncVariables(draft) }, channel);
}

/** Variables offered by "Insert variable", with an example value. */
export const COMMON_VARIABLES = ['first_name', 'order_number', 'date', 'time', 'amount', 'location'].map((name) => ({
  name,
  example: EXAMPLES[name],
}));
