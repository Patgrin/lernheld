// Vorlage. Die echte Datei js/config.js wird beim Bereitstellen (GitHub Action) aus
// Repository-Variablen erzeugt oder lokal per `npm run config:local` angelegt.
// Der „Publishable/Anon Key“ ist für Browser bestimmt und kein Geheimnis – Schutz erfolgt über RLS.
export default {
  supabaseUrl: 'https://DEIN-PROJEKT.supabase.co',
  supabaseKey: 'sb_publishable_...',
  childEmailDomain: 'kinder.lernheld.invalid',
};
