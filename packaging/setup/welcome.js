const fr = {
  language: 'Langue du guide',
  steps: 'Étapes de l’installation',
  afterSetup: 'Après l’installation',
  title: 'Ajoute ScrollKit à Chrome',
  lead: 'Installe ScrollKit dans Chrome, puis ouvre le lecteur sur X.',
  tabAddress: 'Ouvrir Extensions',
  tabMode: 'Mode développeur',
  tabFolder: 'Choisir le dossier',
  tabUse: 'Ouvrir ScrollKit',
  address: 'Ouvre la page des extensions',
  addressHelp:
    'Copie cette adresse. Ouvre un nouvel onglet avec Ctrl+T, colle l’adresse et appuie sur Entrée. Garde ce guide ouvert dans son onglet.',
  addressLabel: 'Adresse de la page des extensions Chrome',
  addressHint: 'Colle l’adresse dans la barre du nouvel onglet',
  enter: 'Entrée',
  copyAddress: 'Copier l’adresse',
  mode: 'Active le Mode développeur',
  modeHelp:
    'Active le « Mode développeur » en haut à droite. Reviens à ce guide et clique sur « Étape suivante » pour récupérer le chemin du dossier.',
  modeAlt: 'Interrupteur du Mode développeur entouré en haut à droite de la page Extensions.',
  loadAlt: 'Bouton Charger l’extension non empaquetée entouré en haut à gauche de la page Extensions.',
  folder: 'Sélectionne le dossier ScrollKit',
  folderPrepare: 'Copie le chemin ci-dessous avant de retourner dans l’onglet Extensions.',
  folderLoad: 'Dans l’onglet Extensions, clique sur « Charger l’extension non empaquetée » en haut à gauche.',
  folderPaste: 'Colle le chemin dans la barre d’adresse en haut de la fenêtre Windows, puis appuie sur Entrée.',
  folderConfirm: 'Clique sur « Sélectionner un dossier » en bas à droite.',
  folderLabel: 'Dossier ScrollKit installé',
  copyFolder: 'Copier le chemin',
  missingPath: 'Lance « Install ScrollKit (Windows) » pour afficher le chemin sur ton ordinateur.',
  pickerTitle: 'Sélectionner le répertoire de l’extension',
  pickerFolder: 'Dossier de l’extension ScrollKit',
  selectFolder: 'Sélectionner un dossier',
  back: 'Retour',
  next: 'Étape suivante →',
  openX: 'Ouvrir X ↗',
  check: 'Quand la carte ScrollKit apparaît dans la page Extensions, reviens ici et clique sur « Étape suivante ».',
  use: 'Retrouve ScrollKit',
  useChrome: 'Dans Chrome',
  useChromeHelp: 'Clique sur l’icône Extensions (la pièce de puzzle) en haut à droite de Chrome.',
  pinChrome: 'Clique sur l’épingle à droite de ScrollKit pour l’ajouter à la barre d’outils.',
  pinnedChrome: 'Si l’épingle est barrée, ScrollKit est déjà épinglé. Clique sur son icône dans la barre d’outils pour l’ouvrir.',
  useX: 'Sur X',
  useXHelp:
    'Ouvre ou actualise X. Clique sur ScrollKit en haut à droite de la page, ou sur l’icône ScrollKit en haut à droite d’une vidéo pour lire cette vidéo dans le lecteur.',
  extensionMenu: 'Extensions',
  useAlt: 'Le bouton ScrollKit en haut à droite de la page et l’icône ScrollKit sur une vidéo sont entourés.',
  remote: 'Utiliser la télécommande mobile',
  remoteHelp:
    'Ouvre « ScrollKit Remote » dans le menu Démarrer. Choisis ensuite « Télécommande mobile » dans le popup ScrollKit.',
  update: 'Tu mets ScrollKit à jour ?',
  updateHelp: 'Si ScrollKit est déjà installé, clique sur la flèche de rechargement sur sa carte dans la page Extensions.',
};

const params = new URLSearchParams(location.hash.slice(1));
const installedPath = params.get('path');
const pathInput = document.getElementById('path');
const pathButton = document.querySelector('[data-copy="path"]');
const steps = [...document.querySelectorAll('[data-step]')];
const stepButtons = [...document.querySelectorAll('[data-go]')];
const languageButtons = [...document.querySelectorAll('[data-language]')];
const back = document.getElementById('back');
const next = document.getElementById('next');
const status = document.getElementById('copy-status');
const captures = [...document.querySelectorAll('[data-image]')];
const localized = [
  ...[...document.querySelectorAll('[data-text]')].map(element => ({
    element,
    key: element.dataset.text,
    attribute: null,
    original: element.textContent,
  })),
  ...[...document.querySelectorAll('[data-label]')].map(element => ({
    element,
    key: element.dataset.label,
    attribute: 'aria-label',
    original: element.getAttribute('aria-label'),
  })),
  ...[...document.querySelectorAll('[data-alt]')].map(element => ({
    element,
    key: element.dataset.alt,
    attribute: 'alt',
    original: element.alt,
  })),
];
let language = 'en';
let current = 0;

function setStatus(message = '', failed = false) {
  status.textContent = message;
  status.toggleAttribute('data-failed', failed);
}

function setLanguage(value) {
  language = value;
  document.documentElement.lang = language;
  document.title = language === 'fr' ? 'ScrollKit · Installation dans Chrome' : 'ScrollKit · Chrome setup';
  for (const { element, key, attribute, original } of localized) {
    const text = language === 'fr' ? fr[key] : original;
    if (attribute) element.setAttribute(attribute, text);
    else element.textContent = text;
  }
  for (const capture of captures) {
    capture.src = `images/${capture.dataset.image}-${language}.png`;
  }
  for (const button of languageButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.language === language));
  }
  setStatus();
}

function showStep(index) {
  if (!steps[index]) return;
  current = index;
  for (const [step, section] of steps.entries()) {
    section.hidden = step !== current;
    const button = stepButtons[step];
    if (step === current) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
  back.hidden = current === 0;
  next.hidden = current === steps.length - 1;
  setStatus();
  steps[current].querySelector('h2').focus();
}

async function copy(input) {
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    const focused = document.activeElement;
    input.focus();
    input.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {}
    if (!copied) {
      setStatus(
        language === 'fr' ? 'Appuie sur Ctrl+C pour copier le texte sélectionné.' : 'Press Ctrl+C to copy the selected text.',
        true,
      );
      return;
    }
    focused?.focus();
  }
  setStatus(language === 'fr' ? 'Copié dans le presse-papiers.' : 'Copied to the clipboard.');
}

pathInput.value = installedPath || 'C:\\…\\ScrollKit\\extension';
pathButton.disabled = !installedPath;
document.getElementById('missing-path').hidden = Boolean(installedPath);
setLanguage((params.get('lang') || navigator.language).toLowerCase().startsWith('fr') ? 'fr' : 'en');

for (const button of languageButtons) {
  button.addEventListener('click', () => setLanguage(button.dataset.language));
}
for (const button of stepButtons) {
  button.addEventListener('click', () => showStep(Number(button.dataset.go)));
}
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', () => copy(document.getElementById(button.dataset.copy)));
}
back.addEventListener('click', () => showStep(current - 1));
next.addEventListener('click', () => showStep(current + 1));
