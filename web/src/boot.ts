/** The first file of the app. English needs its words before any page module runs: many of them keep words in constants. */
import './lib/legacyStorage'
import { pickedLanguage } from './i18n/language'
import { setHubWords, setWords } from './i18n/runtime'

async function start() {
    if (pickedLanguage() === 'en') try {
        const [{ en }, { enHub }, demo] = await Promise.all([import('./i18n/en'), import('./i18n/enHub'), import.meta.env.VITE_DEMO === '1' ? import('./i18n/enDemo') : null])
        setWords({ ...en, ...demo?.enDemo }); setHubWords(enHub)
    } catch { /* not there: the pages come in Chinese */ }
    await import('./main')
}
void start()
