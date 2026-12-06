# How this works

There are 2 main parts of the app:

1. renderer: this is the HTML/Javascript-based UI rendered within the Electron container. This runs Vue.js, a React-like Javascript framework for rendering front-end.
2. main: includes the main app (written in Electron). Handles keyboard shortcuts, brings up the UI and overlays.

Note that these 2 both depend on each other, and one cannot run without the other.

# How to develop

The most up-to-date instructions can always be derived from CI:

[.github/workflows/main.yml](https://github.com/SnosMe/awakened-poe-trade/blob/master/.github/workflows/main.yml)

Here's what that looks like as of 2026-08-01.

```shell
cd renderer
npm ci
npm run dev

# In a second shell
cd main
npm ci
npm run dev
```

# How to build

```shell
cd renderer
npm ci
npm run build

cd ../main
npm ci
npm run build
# We want to sign with a distribution certificate to ensure other users can
# install without errors
CSC_NAME="Certificate name in Keychain" npm run package
```

## Publier les mises à jour Windows de Staton

Après compilation, passe le dépôt public au script de préparation avec
`-UpdatesRepository 'compte/staton-releases'`. Ce dépôt peut contenir uniquement
un README et les installateurs joints aux publications.

Dans l’espace de travail Staton, lance `work/Test-StatonOcr.ps1` en passant
`-ScreenshotsDirectory`, `-PortableDirectory` et `-InstallerOutputPath`. Le script
rejoue les captures et leurs variantes compressées, puis vérifie l’overlay et
les requêtes Trade simulées avant de compiler le MSI. Sans `-InstallerOutputPath`,
il lance uniquement les tests.

Publie le MSI dans une GitHub Release stable et marquée comme dernière version.
Utilise le tag `v3.30.107` et le fichier
`Staton-poe-trade-3.30.107-Setup-x64.msi` en remplaçant les deux numéros par la
version du paquet. Staton vérifie ce dépôt au démarrage. Lorsque GitHub fournit
l’empreinte SHA-256 du MSI, les installations Windows peuvent télécharger,
vérifier et lancer ce paquet depuis Staton. La page de téléchargement reste
disponible pour les installations portables.
