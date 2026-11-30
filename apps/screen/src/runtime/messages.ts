/**
 * Texts of the universal screen runtime. French phrases are the source (as in the rest of the screen); English
 * comes from this table, which a test keeps identical to the shared catalog (packages/i18n). The runtime translates
 * its own messages and the static markup, so even legacy TV browsers without the ES module get both languages.
 *
 * ES5 style: compiled into screen-boot.js.
 */

export var EN: { [french: string]: string } = {
  'ScrollKit · Écran': 'ScrollKit · Screen',
  'Connecter cet écran': 'Connect this screen',
  Ouvre: 'Open',
  Écrans: 'Screens',
  'dans la télécommande sur ton téléphone, puis saisis ce code.': 'on the phone remote, then enter this code.',
  'Code de l’écran': 'Screen code',
  'Chargement du code…': 'Loading screen code…',
  'Nouveau code': 'New code',
  'Lecteur sur écran externe': 'External screen player',
  'Publication X': 'X post',
  'Activer le son': 'Turn on sound',
  'Couper le son ici': 'Mute this screen',
  'Lancer la vidéo': 'Start video',
  'Plein écran': 'Fullscreen',
  'Cet écran ne peut pas lire cette vidéo.': 'This screen can’t play the video.',
  'Cette vidéo est disponible sur l’ordinateur.': 'This video is available on the computer.',
  'En attente d’une vidéo sur ScrollKit…': 'Waiting for a video on ScrollKit…',
  'La vidéo se charge…': 'Loading video…',
  'Reconnexion à ScrollKit…': 'Reconnecting to ScrollKit…',
  'Le code a expiré ou la diffusion a été arrêtée.': 'The code expired or sharing stopped.',
  'Impossible de contacter ScrollKit.': 'Couldn’t reach ScrollKit.',
  'Optimisation de la lecture…': 'Optimizing playback…',
  'Appuie sur OK pour activer le son.': 'Press OK to turn on sound.',
  'Ce format vidéo n’est pas pris en charge par cet écran.': 'This screen doesn’t support this video format.',
  'La vidéo n’arrive pas jusqu’à cet écran. Vérifie le Wi-Fi de la TV et de l’ordinateur. Nouvel essai…':
    'The video isn’t reaching this screen. Check the Wi-Fi of the TV and the computer. Trying again…',
  'Accès média': 'Media access',
  'ticket (le lecteur natif n’envoie pas le cookie)': 'ticket (the native player sends no cookie)',
  'après un saut': 'after a seek',
  Synchro: 'Sync',
  'suit l’ordinateur (son sur l’ordinateur)': 'follows the computer (sound on the computer)',
  'libre (son ici ou coupé)': 'free (sound here or off)',
  'Changements de vitesse': 'Speed changes',
  'Cet écran n’est plus autorisé. Associe-le à nouveau.': 'This screen is no longer allowed. Pair it again.',
  'Son sur l’ordinateur': 'Sound on the computer',
  'Son sur un autre écran': 'Sound on another screen',
  'Son sur cet écran': 'Sound on this screen',
  Diagnostic: 'Diagnostics',
  'Sélection de la source': 'Source selection',
  'Dernier essai vidéo': 'Last video attempt',
  'Requête directe au relais': 'Direct request to relay',
  'Requête avec ticket': 'Request with ticket',
  'Aucune requête récente reçue': 'No recent request received',
  'octets envoyés': 'bytes sent',
  'Cookie absent': 'Missing cookie',
  'Cookie refusé': 'Cookie rejected',
  'Ticket refusé': 'Ticket rejected',
  'Délai du relais dépassé': 'Relay timed out',
  'Connexion fermée avant la fin': 'Connection closed early',
  'En attente des en-têtes': 'Waiting for headers',
  'Transfert en cours': 'Transfer in progress',
  'Ou scanne ce code avec ton téléphone.': 'Or scan this code with your phone.',
  Fermer: 'Close',
  indisponible: 'unavailable',
  Langue: 'Language',
  'J’aime :': 'Likes:',
  'Retweets :': 'Reposts:',
  'Signets :': 'Bookmarks:',
};

var language = 'fr';

function stored(): string {
  try {
    return window.localStorage ? window.localStorage.getItem('scrollkit-language') || '' : '';
  } catch (_error) {
    return '';
  }
}

/** The saved choice, else the browser language (French for `fr*`, English otherwise). */
export function detectLanguage(): string {
  var saved = stored();
  if (saved === 'en' || saved === 'fr') return saved;
  var browser = (navigator.language || (navigator as { userLanguage?: string }).userLanguage || '').toLowerCase();
  return browser.indexOf('fr') === 0 ? 'fr' : 'en';
}

export function setLanguage(value: string): void {
  language = value === 'en' ? 'en' : 'fr';
  try {
    if (window.localStorage) window.localStorage.setItem('scrollkit-language', language);
  } catch (_error) {}
  if (document.documentElement) document.documentElement.lang = language;
}

export function currentLanguage(): string {
  return language;
}

export function t(message: string): string {
  return language === 'en' && EN[message] ? EN[message] : message;
}

interface LocalizedNode extends Node {
  scrollkitSource?: string;
}

interface LocalizedElement extends Element {
  scrollkitAttributes?: { [name: string]: string };
}

var ATTRIBUTES = ['title', 'aria-label', 'alt'];

/** Translates the static markup below `root` (text nodes and a few attributes) and remembers the sources. */
export function localize(root: Node): void {
  var children = root.childNodes;
  for (var index = 0; index < children.length; index++) {
    var node = children[index] as LocalizedNode | undefined;
    if (!node) continue;
    if (node.nodeType === 3) {
      var data = node.nodeValue || '';
      var source = node.scrollkitSource;
      if (source === undefined) {
        var phrase = data.replace(/^\s+|\s+$/g, '');
        if (!phrase || !EN[phrase]) continue;
        node.scrollkitSource = source = phrase;
      }
      var whole = node.nodeValue || '';
      var translated = t(source);
      var current = language === 'en' ? source : EN[source] || source;
      if (whole.indexOf(translated) < 0) node.nodeValue = whole.replace(current, translated);
    } else if (node.nodeType === 1) {
      var element = node as LocalizedElement;
      for (var a = 0; a < ATTRIBUTES.length; a++) {
        var name = ATTRIBUTES[a] || '';
        var remembered = element.scrollkitAttributes && element.scrollkitAttributes[name];
        var value = remembered || element.getAttribute(name);
        if (!value || !EN[value]) continue;
        if (!element.scrollkitAttributes) element.scrollkitAttributes = {};
        element.scrollkitAttributes[name] = value;
        element.setAttribute(name, t(value));
      }
      localize(node);
    }
  }
}
