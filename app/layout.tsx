import type { Metadata, Viewport } from "next";
import { I18nProvider } from "../components/i18n/i18n-provider";
import { RegisterServiceWorker } from "../components/pwa/register-service-worker";
import { ToastProvider } from "../components/ui/toast-provider";
import { localeBootScript } from "../lib/i18n/locale";
import { resolveRequestLocale } from "../lib/i18n/request-locale";
import "./globals.css";

export const metadata: Metadata = {
  title: "QualityFriend",
  description: "Hotel Operations, einfach organisiert.",
  applicationName: "QualityFriend",
  appleWebApp: {
    capable: true,
    title: "QualityFriend",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  other: {
    "apple-mobile-web-app-capable": "yes",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#1c2233",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const { locale, source } = await resolveRequestLocale();
  return (
    <html lang={locale} data-locale-source={source} className="h-full antialiased">
      <body className="min-h-full">
        <script id="qualityfriend-locale-boot" dangerouslySetInnerHTML={{ __html: localeBootScript() }} />
        <RegisterServiceWorker />
        <I18nProvider initialLocale={locale}><ToastProvider>{children}</ToastProvider></I18nProvider>
      </body>
    </html>
  );
}
