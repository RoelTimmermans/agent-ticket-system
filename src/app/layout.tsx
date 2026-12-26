import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";
import "./globals.css";

// Het lettertype van het thema (token: --theme-font-sans). Zelf gehost door Next.
const hanken = Hanken_Grotesk({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-hanken",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ticket-system",
  description: "Interne issuetracker",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8fafc" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1220" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Geen <main> hier: de app-schil (src/app/(app)) en de losse pagina's (AuthShell) zetten
  // elk hun eigen landmark, anders komt er een main in een main.
  return (
    <html lang="nl" className={hanken.variable}>
      <body>{children}</body>
    </html>
  );
}
