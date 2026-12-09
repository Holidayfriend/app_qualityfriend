import en from "./locales/en.json";
import de from "./locales/de.json";
import it from "./locales/it.json";

const exportForecast = {
  en: {
    tab: "Export",
    title: "Nightly forecast",
    intro: "One row per night for the next 12 months: rooms available, rooms booked, occupancy, and the same night last year at this same point in time.",
    download: "Download JSON",
    loading: "Loading forecast...",
    date: "Date",
    roomsAvailable: "Rooms available",
    roomsBooked: "Rooms booked",
    occupancy: "Occupancy",
    lastYear: "Last year, same point",
    unavailable: "–",
    empty: "No forecast nights in this range.",
    loadFailed: "Could not load the forecast.",
    range: "{count} nights from {from} to {to}",
  },
  de: {
    tab: "Export",
    title: "Forecast je Nacht",
    intro: "Eine Zeile pro Nacht für die nächsten 12 Monate: Zimmer verfügbar, Zimmer gebucht, Auslastung und dieselbe Nacht im Vorjahr zum gleichen Zeitpunkt.",
    download: "JSON herunterladen",
    loading: "Forecast wird geladen...",
    date: "Datum",
    roomsAvailable: "Zimmer verfügbar",
    roomsBooked: "Zimmer gebucht",
    occupancy: "Auslastung",
    lastYear: "Vorjahr, gleicher Zeitpunkt",
    unavailable: "–",
    empty: "Keine Forecast-Nächte in diesem Zeitraum.",
    loadFailed: "Der Forecast konnte nicht geladen werden.",
    range: "{count} Nächte vom {from} bis {to}",
  },
  it: {
    tab: "Esporta",
    title: "Previsione per notte",
    intro: "Una riga per notte per i prossimi 12 mesi: camere disponibili, camere prenotate, occupazione e la stessa notte dell'anno scorso allo stesso momento.",
    download: "Scarica JSON",
    loading: "Caricamento previsione...",
    date: "Data",
    roomsAvailable: "Camere disponibili",
    roomsBooked: "Camere prenotate",
    occupancy: "Occupazione",
    lastYear: "Anno scorso, stesso momento",
    unavailable: "–",
    empty: "Nessuna notte di previsione in questo periodo.",
    loadFailed: "Impossibile caricare la previsione.",
    range: "{count} notti dal {from} al {to}",
  },
} as const;

export const forecastMessages = {
  en: { ...en.forecastMessages, exportForecast: exportForecast.en },
  de: { ...de.forecastMessages, exportForecast: exportForecast.de },
  it: { ...it.forecastMessages, exportForecast: exportForecast.it },
} as const;

export type ForecastMessages = typeof forecastMessages.en;
