# Validation du dépôt source

## Vérifié

- Installation des dépendances renderer avec le lockfile.
- Installation des dépendances Electron avec le lockfile.
- TypeScript renderer validé.
- Build renderer Vite réussi.
- TypeScript Electron validé.
- Build principal Electron réussi.
- Packaging Windows `--dir` réussi.
- Exécutable Windows démarré en mode local pendant 12 secondes sans sortie anticipée.
- ESLint corrigé et validé sans erreur.
- Branche GitHub Actions `source` configurée pour la validation.
- Packaging limité aux branches `master` et aux tags.

## Dépendances à migrationner séparément

- Electron nécessite une migration majeure pour les versions signalées par npm audit.
- Vue 3.2 vers une version corrigée peut nécessiter des adaptations.
- Vue I18n doit migrer vers une version maintenue.
- Vite doit migrer vers une version compatible avec le plugin Vue.
- electron-builder doit migrer sans casser le patch MSI.
- Undici, tar, glob, minimatch et autres outils doivent être revus avec leur impact réel.

## Publication

Aucune release ou tag n'a été créé.
Toute promotion vers `main` doit attendre une revue humaine.
