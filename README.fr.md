<div align="center">

<img src="assets/brand/banners/readme-ice.png" alt="ScrollKit — Control the feed." width="100%">

ScrollKit est une extension Chrome libre pour regarder les vidéos de X. Parcourez un fil vertical, lisez les réponses qui défilent à côté de la vidéo ou continuez dans un mini-lecteur flottant. Pilotez la lecture depuis votre téléphone ou regardez la même vidéo dans le navigateur de votre téléviseur sur le réseau local.

**[Télécharger ScrollKit pour Chrome](downloads/ScrollKit.zip?raw=true)** · [Compiler depuis les sources](docs/DEVELOPMENT.md)

[Installation](#installation) · [Télécommande](#télécommande-mobile) · [Écran externe](#écran-externe) · [Architecture](#architecture) · [English](README.md)

</div>

## Installation

ScrollKit fonctionne sur X avec Chrome 121 ou une version plus récente, ou avec un navigateur Chromium compatible Manifest V3. Installez-le comme extension non empaquetée.

1. [Téléchargez ScrollKit.zip](downloads/ScrollKit.zip?raw=true) et extrayez tout son contenu dans un dossier nommé **ScrollKit**.
2. Ouvrez `chrome://extensions`, activez le **Mode développeur**, puis cliquez sur **Charger l’extension non empaquetée**. Sélectionnez le dossier **ScrollKit** que vous venez d’extraire, celui qui contient `manifest.json`.
3. Ouvrez ou actualisez [x.com](https://x.com), puis cliquez sur **ScrollKit** en haut à droite ou sur une vidéo. Le menu **Extensions** de Chrome (l’icône en forme de pièce de puzzle) donne aussi accès à ScrollKit.

**Installation guidée sous Windows.** Ouvrez **Install ScrollKit (Windows).cmd** dans le dossier extrait. Un guide visuel s’ouvre dans Chrome avec le chemin du dossier installé prêt à copier. Un raccourci vers la télécommande est ajouté au menu Démarrer.

## Utilisation

Faites défiler ou utilisez ↑/↓ pour changer de vidéo, appuyez sur `R` pour afficher les réponses ou sur `P` pour ouvrir le mini-lecteur. Cherchez des vidéos sur n’importe quel sujet dans X (`/`), gardez votre fil d’accueil X à côté de la vidéo (`X`) et prévisualisez une vidéo en laissant la souris sur sa miniature. Le lecteur propose aussi la découverte au hasard, les sous-titres, la traduction, une vitesse de 0,25× à 2× et les boucles A–B. Appuyez sur `?` pour voir les raccourcis. [Guide d’utilisation](docs/USAGE.fr.md)

<p align="center">
  <img src="assets/screenshots/desktop/player-replies.png" alt="Le lecteur ScrollKit sur ordinateur, avec une vidéo verticale et les réponses qui défilent à côté" width="100%">
</p>

## Télécommande mobile

Choisissez **Télécommande mobile** dans le popup de l’extension Chrome et autorisez la connexion locale. Sous Windows, après l’installation guidée, le popup démarre le relais pour vous ; ailleurs, ouvrez **Start ScrollKit Remote** pour votre système dans le dossier extrait. Jumelez ensuite le téléphone sur le même Wi-Fi à l’aide du QR code et du code à six chiffres.

La télécommande offre un pavé avec la vitesse et le volume sous les pouces, une recherche pour lancer un fil sur n’importe quel thème, l’historique de la session, les réponses de la publication et les réglages d’affichage du lecteur. [Configuration et dépannage](docs/USAGE.fr.md#télécommande-mobile)

## Écran externe

Une fois le relais lancé, ouvrez l’adresse **Écran externe** indiquée dans le popup sur le navigateur de votre TV, console ou ordinateur. Validez le code de l’écran depuis le popup ou le téléphone pour y lire la vidéo en cours, avec sa publication et les commentaires à l’écran. Avec le son sur l’ordinateur, la TV reste synchronisée ; avec le son sur la TV, elle lit de façon fluide à son rythme. ScrollKit choisit la meilleure qualité que l’écran peut lire sans saccades. [Guide de jumelage](docs/USAGE.fr.md#écran-externe) · [Compatibilité des navigateurs et appareils](docs/RECEIVERS.md)

<p align="center">
  <img src="assets/screenshots/mobile/remote-player.png" alt="Commandes de lecture sur la télécommande mobile" width="25%">
  <img src="assets/screenshots/screen/playing.png" alt="Vidéo en cours de lecture sur un écran externe" width="65%">
</p>

## Confidentialité

ScrollKit fonctionne localement sans compte, service hébergé, statistiques ni télémétrie. Il utilise votre session X déjà ouverte dans Chrome. Le relais facultatif tourne sur votre ordinateur pour relier vos appareils. [Politique de confidentialité](PRIVACY.md) · [Sécurité](SECURITY.md)

## Architecture

| Application | Rôle |
| --- | --- |
| [`apps/extension/`](apps/extension/) | Extension Chrome avec le lecteur X, le mini-lecteur et le popup. |
| [`apps/remote/`](apps/remote/) | Application web qui transforme votre téléphone en télécommande. |
| [`apps/screen/`](apps/screen/) | Lecteur web pour les téléviseurs et autres écrans externes. |
| [`apps/relay/`](apps/relay/) | Relais local Node.js qui sert les applications web et les relie à Chrome. |

Le code partagé et l’adaptateur X sont dans [`packages/`](packages/). Dans le dépôt, [`remote/server.mjs`](remote/server.mjs) permet de continuer à utiliser la commande documentée de lancement du relais. [`packaging/`](packaging/) contient l’installateur et les lanceurs, [`tools/`](tools/) les outils de build et de packaging, [`tests/`](tests/) les suites de tests et [`assets/`](assets/) les fichiers de marque et les captures.

## Développement

Le [guide de développement](docs/DEVELOPMENT.md) couvre les builds, les tests et le packaging. Le [guide d’architecture](docs/ARCHITECTURE.md) décrit l’organisation du monorepo. Pour contribuer, consultez [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

ScrollKit est distribué sous [GNU AGPL v3.0 uniquement](LICENSE). Les ZIP de distribution incluent le code source correspondant et les mentions des dépendances. Icônes [Lucide](https://lucide.dev). ScrollKit est indépendant de X Corp.
